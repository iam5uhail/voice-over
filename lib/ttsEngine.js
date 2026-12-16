const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { getFfmpegBin, execFfmpeg } = require('./voiceAnalyzer');

const IS_VERCEL = Boolean(process.env.VERCEL || process.env.NOW_REGION);
const RUNTIME_ROOT = IS_VERCEL ? path.join(os.tmpdir(), 'voice-over') : path.join(__dirname, '..');
const CACHE_DIR = path.join(RUNTIME_ROOT, 'cache');
const OUTPUTS_DIR = path.join(RUNTIME_ROOT, 'outputs');
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (_) {}
try { fs.mkdirSync(OUTPUTS_DIR, { recursive: true }); } catch (_) {}

const EMOTION_MODS = {
  neutral: { rateDelta: 0, pitchDelta: 0, extraAf: '' },
  calm: { rateDelta: -8, pitchDelta: -2, extraAf: 'equalizer=f=180:width_type=h:width=120:g=1.2' },
  warm: { rateDelta: -5, pitchDelta: -1, extraAf: 'equalizer=f=150:width_type=h:width=120:g=2.0' },
  sad: { rateDelta: -14, pitchDelta: -5, extraAf: 'lowpass=f=6800,equalizer=f=220:width_type=h:width=140:g=1.5' },
  excited: { rateDelta: +8, pitchDelta: +4, extraAf: 'equalizer=f=3200:width_type=h:width=1400:g=2.0' },
  suspense: { rateDelta: -12, pitchDelta: -6, extraAf: 'highpass=f=85,equalizer=f=140:width_type=h:width=100:g=2.5,lowpass=f=6400' },
  angry: { rateDelta: +4, pitchDelta: -3, extraAf: 'acompressor=threshold=-16dB:ratio=3:attack=8:release=100' },
};

function parseSignedPct(str, fallback = 0) {
  const n = parseInt(String(str || '0').replace('%', ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

function formatSignedPct(n) {
  const clamped = Math.max(-50, Math.min(50, Math.round(n)));
  return `${clamped >= 0 ? '+' : ''}${clamped}%`;
}

function hasDevanagari(text) {
  return /[\u0900-\u097F]/.test(String(text || ''));
}

function applyPronunciationRules(text, dictObj) {
  let out = String(text || '');
  if (!dictObj || !Array.isArray(dictObj.rules)) return out;
  for (const rule of dictObj.rules) {
    const from = String(rule.from || '').trim();
    const to = String(rule.to || '').trim();
    if (!from) continue;
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isAlpha = /^[A-Za-z0-9_]+$/.test(from);
    const re = isAlpha ? new RegExp(`\\b${escaped}\\b`, 'gi') : new RegExp(escaped, 'g');
    out = out.replace(re, to);
  }
  return out;
}

function formatTextWithStoryPauses(text, useStoryPauses) {
  let out = String(text || '').trim();
  // Only add subtle pauses for explicit [pause] tags or blank lines; keep sentence flow natural
  out = out.replace(/\[pause[^\]]*\]/gi, ', ');
  if (useStoryPauses) {
    out = out.replace(/\n{2,}/g, '. ').replace(/\n+/g, ', ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function splitTextIntoChunks(text, maxLen = 850) {
  const clean = String(text || '').trim();
  if (clean.length <= maxLen) return [clean];

  const sentences = clean.split(/(?<=[.!?।\n])\s+/);
  const chunks = [];
  let current = '';

  for (const s of sentences) {
    if ((current + ' ' + s).trim().length > maxLen && current.length > 0) {
      chunks.push(current.trim());
      current = s;
    } else {
      current = (current + ' ' + s).trim();
    }
  }
  if (current.trim().length > 0) chunks.push(current.trim());
  return chunks.length > 0 ? chunks : [clean];
}

function resolveNeuralVoice(voiceObj, text, language) {
  let baseVoice = voiceObj?.profile?.neuralVoice || 'en-US-AndrewMultilingualNeural';
  const gender = String(voiceObj?.gender || '').toLowerCase();
  const isHindiText = language === 'hi' || (language === 'auto' && hasDevanagari(text));
  const isEnIn = language === 'en-in';

  if (isHindiText && !baseVoice.startsWith('hi-IN')) {
    baseVoice = gender === 'female' ? 'hi-IN-SwaraNeural' : 'hi-IN-MadhurNeural';
  } else if (language === 'en' && baseVoice.startsWith('hi-IN')) {
    baseVoice = gender === 'female' ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
  } else if (isEnIn && !baseVoice.startsWith('en-IN')) {
    baseVoice = gender === 'female' ? 'en-IN-NeerjaExpressiveNeural' : 'en-IN-PrabhatNeural';
  }
  return baseVoice;
}

async function synthesizeEdgeChunk(text, voice, rateStr, pitchStr, outFile) {
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text, {
      rate: rateStr,
      pitch: pitchStr,
    });
    await new Promise((resolve, reject) => {
      const chunks = [];
      const timer = setTimeout(() => reject(new Error('Edge TTS stream timed out')), 25000);
      audioStream.on('data', (c) => chunks.push(c));
      audioStream.on('end', () => {
        clearTimeout(timer);
        const buf = Buffer.concat(chunks);
        if (buf.length < 400) return reject(new Error('Edge TTS returned empty audio'));
        fs.writeFileSync(outFile, buf);
        resolve();
      });
      audioStream.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  } finally {
    try {
      tts.close();
    } catch (_) {}
  }
}

/**
 * Build FFmpeg atempo chain for any speed in [0.5, 2.0].
 */
function buildAtempoFilter(speed) {
  const s = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  if (Math.abs(s - 1.0) < 0.01) return '';
  return `atempo=${s.toFixed(2)}`;
}

async function masterAudioFile({ rawPath, outPath, af, speed = 1.0, volume = 1.0, sampleRate = 44100, format = 'mp3' }) {
  const filters = [];
  if (af) filters.push(af);
  const tempo = buildAtempoFilter(speed);
  if (tempo) filters.push(tempo);
  const vol = Math.max(0.2, Math.min(2.5, Number(volume) || 1.0));
  if (Math.abs(vol - 1.0) >= 0.01) {
    filters.push(`volume=${vol.toFixed(2)}`);
  }

  const sr = [16000, 22050, 24000, 44100, 48000].includes(Number(sampleRate)) ? Number(sampleRate) : 44100;
  const args = ['-y', '-i', rawPath];
  if (filters.length > 0) {
    args.push('-af', filters.join(','));
  }
  args.push('-ar', String(sr), '-ac', '1');
  if (format === 'wav') {
    args.push('-c:a', 'pcm_s16le');
  } else {
    args.push('-c:a', 'libmp3lame', '-b:a', '192k');
  }
  args.push(outPath);
  await execFfmpeg(args);
}

function probeDurationSec(filePath) {
  return new Promise((resolve) => {
    execFile(getFfmpegBin(), ['-i', filePath], { timeout: 10000 }, (_err, _out, stderr) => {
      const m = String(stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (!m) return resolve(0);
      const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      resolve(Number(sec.toFixed(2)));
    });
  });
}

async function concatAudioFiles(filePaths, outPath, pauseMs = 600, sampleRate = 44100, format = 'mp3') {
  if (!filePaths.length) throw new Error('No audio clips to merge');
  const tmpDir = path.join(CACHE_DIR, 'merge_' + crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    const sr = Number(sampleRate) || 44100;
    const silencePath = path.join(tmpDir, 'silence.wav');
    const sec = Math.max(0.05, Math.min(4.0, (Number(pauseMs) || 600) / 1000));
    await execFfmpeg([
      '-y', '-f', 'lavfi', '-i', `anullsrc=r=${sr}:cl=mono`,
      '-t', sec.toFixed(2), '-c:a', 'pcm_s16le', silencePath,
    ]);

    const normFiles = [];
    for (let i = 0; i < filePaths.length; i++) {
      const nPath = path.join(tmpDir, `seg_${i}.wav`);
      await execFfmpeg([
        '-y', '-i', filePaths[i], '-ar', String(sr), '-ac', '1', '-c:a', 'pcm_s16le', nPath,
      ]);
      normFiles.push(nPath);
      if (i < filePaths.length - 1 && pauseMs > 0) {
        normFiles.push(silencePath);
      }
    }

    const listPath = path.join(tmpDir, 'list.txt');
    fs.writeFileSync(listPath, normFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');

    const outArgs = ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-ar', String(sr), '-ac', '1'];
    if (format === 'wav') {
      outArgs.push('-c:a', 'pcm_s16le');
    } else {
      outArgs.push('-c:a', 'libmp3lame', '-b:a', '192k');
    }
    outArgs.push(outPath);
    await execFfmpeg(outArgs, 90000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function synthesizeViaGemini({ apiKey, text, voiceObj, emotion = 'neutral', language = 'auto', outRawPath }) {
  const key = String(apiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!key) {
    throw new Error('Gemini API Key is required for Gemini 2.5 Story HD. Add your free key from aistudio.google.com in Engine & Colab GPU.');
  }

  const isFemale = String(voiceObj?.gender || '').toLowerCase() === 'female';
  let geminiVoice = voiceObj?.profile?.geminiVoice || voiceObj?.geminiVoice;
  if (!geminiVoice) {
    if (isFemale) {
      geminiVoice = 'Aoede';
    } else {
      const f0 = Number(voiceObj?.analysis?.medianF0 || 125);
      geminiVoice = f0 <= 125 ? 'Charon' : 'Orus';
    }
  }

  const emotionPrompts = {
    neutral: 'Speak naturally, smoothly, and clearly as a calm human documentary storyteller:',
    calm: 'Speak slowly, deeply, calmly, and soothingly in a relaxed human storytelling voice with natural pauses:',
    warm: 'Narrate warmly, gently, and smoothly like a human audiobook storyteller:',
    sad: 'Narrate softly with gentle sadness, emotional depth, and slow calm pacing:',
    suspense: 'Narrate in a low, calm, gripping documentary mystery voice with deliberate pauses:',
    excited: 'Narrate with bright, engaging, expressive storytelling energy:',
    angry: 'Narrate in a firm, intense, commanding dramatic voice:',
  };

  const langHint = (language === 'hi' || (language === 'auto' && hasDevanagari(text)))
    ? 'Use natural, pure, fluent Hindi pronunciation.'
    : '';
  const stylePrefix = `${emotionPrompts[emotion] || emotionPrompts.neutral} ${langHint}`.trim();
  const chunks = splitTextIntoChunks(text, 1200);
  const segFiles = [];

  try {
    for (let i = 0; i < chunks.length; i++) {
      const prompt = `${stylePrefix}\n\n${chunks[i]}`;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(key)}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: geminiVoice },
              },
            },
          },
        }),
        signal: AbortSignal.timeout(45000),
      });

      if (!resp.ok) {
        const errTxt = await resp.text().catch(() => '');
        throw new Error(`Gemini TTS HTTP ${resp.status}: ${errTxt.slice(0, 180)}`);
      }
      const data = await resp.json();
      const inline = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const b64 = inline?.data;
      if (!b64) throw new Error('Gemini TTS returned empty audio');

      const pcmBuf = Buffer.from(b64, 'base64');
      const mime = String(inline?.mimeType || '').toLowerCase();
      const segOut = path.join(CACHE_DIR, `gm_${Date.now()}_${i}.wav`);

      if (mime.includes('wav')) {
        fs.writeFileSync(segOut, pcmBuf);
      } else {
        const pcmPath = segOut + '.pcm';
        fs.writeFileSync(pcmPath, pcmBuf);
        const ffArgs = mime.includes('mpeg') || mime.includes('mp3')
          ? ['-y', '-i', pcmPath, '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', segOut]
          : ['-y', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', pcmPath, segOut];
        await execFfmpeg(ffArgs);
        try { fs.unlinkSync(pcmPath); } catch (_) {}
      }
      segFiles.push(segOut);
    }

    if (segFiles.length === 1) {
      fs.renameSync(segFiles[0], outRawPath);
    } else {
      await concatAudioFiles(segFiles, outRawPath, 280, 24000, 'wav');
      segFiles.forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
    }
  } catch (err) {
    segFiles.forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
    throw err;
  }
}

async function synthesizeViaColab({ colabUrl, text, speakerWavPath, language, speed, exaggeration, cfgWeight, temperature, outRawPath }) {
  if (!colabUrl) {
    throw new Error('Colab Neural Clone URL is not configured. Open "Pro Neural Clone" in the left sidebar, run VoiceOver_Colab_Server.ipynb in Google Colab (T4 GPU), and paste the tunnel URL.');
  }
  const cleanUrl = colabUrl.replace(/\/+$/, '');
  const form = new FormData();
  form.append('text', text);
  form.append('language', language === 'en-in' ? 'en' : (language === 'auto' && hasDevanagari(text) ? 'hi' : (language === 'hi' ? 'hi' : 'en')));
  form.append('speed', String(speed || 1.0));
  form.append('exaggeration', String(exaggeration ?? 0.35));
  form.append('cfg_weight', String(cfgWeight ?? 0.45));
  form.append('temperature', String(temperature ?? 0.45));

  if (speakerWavPath && fs.existsSync(speakerWavPath)) {
    const buf = fs.readFileSync(speakerWavPath);
    form.append('speaker_wav', new Blob([buf], { type: 'audio/wav' }), 'speaker.wav');
  }

  const resp = await fetch(`${cleanUrl}/tts`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(120000),
  });
  if (!resp.ok) {
    const errTxt = await resp.text().catch(() => '');
    throw new Error(`Colab Neural server returned HTTP ${resp.status}: ${errTxt || resp.statusText}`);
  }
  const arrBuf = await resp.arrayBuffer();
  fs.writeFileSync(outRawPath, Buffer.from(arrBuf));
}

async function generateSpeech({
  text,
  voiceObj,
  modelId = 'sonic-story-local',
  language = 'auto',
  sampleRate = 44100,
  speed = 1.0,
  volume = 1.0,
  emotion = 'neutral',
  pronunciationDict = null,
  settings = {},
  outputFormat = 'mp3',
}) {
  const id = `gen_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const processedText = applyPronunciationRules(text, pronunciationDict);
  if (!processedText.trim()) {
    throw new Error('Transcript text cannot be empty');
  }

  const emotionMod = EMOTION_MODS[emotion] || EMOTION_MODS.neutral;
  const outExt = outputFormat === 'wav' ? 'wav' : 'mp3';
  const finalFilename = `${id}.${outExt}`;
  const finalPath = path.join(OUTPUTS_DIR, finalFilename);
  const rawTmp = path.join(CACHE_DIR, `${id}_raw.wav`);

  if (modelId === 'colab-neural') {
    let speakerWavPath = null;
    if (voiceObj?.sampleFile) {
      const tmpSample = path.join(RUNTIME_ROOT, 'uploads', 'voices', voiceObj.sampleFile);
      const bundledSample = path.join(__dirname, '..', 'uploads', 'voices', voiceObj.sampleFile);
      speakerWavPath = fs.existsSync(tmpSample) ? tmpSample : (fs.existsSync(bundledSample) ? bundledSample : null);
    }

    await synthesizeViaColab({
      colabUrl: settings.colabUrl,
      text: processedText,
      speakerWavPath,
      language,
      speed,
      exaggeration: settings.exaggeration,
      cfgWeight: settings.cfgWeight,
      temperature: settings.temperature,
      outRawPath: rawTmp,
    });

    await masterAudioFile({
      rawPath: rawTmp,
      outPath: finalPath,
      af: 'loudnorm=I=-16:TP=-1.5:LRA=8',
      speed: 1.0,
      volume,
      sampleRate,
      format: outExt,
    });
    try { fs.unlinkSync(rawTmp); } catch (_) {}
  } else if (modelId === 'gemini-tts') {
    await synthesizeViaGemini({
      apiKey: settings.geminiApiKey,
      text: processedText,
      voiceObj,
      emotion,
      language,
      outRawPath: rawTmp,
    });

    await masterAudioFile({
      rawPath: rawTmp,
      outPath: finalPath,
      af: 'highpass=f=65,equalizer=f=145:width_type=h:width=120:g=1.8,acompressor=threshold=-20dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8',
      speed,
      volume,
      sampleRate,
      format: outExt,
    });
    try { fs.unlinkSync(rawTmp); } catch (_) {}
  } else {
    // Built-in Sonic Story Local Free Engine (Edge Neural + FFmpeg Acoustic Clone & Mastering)
    const neuralVoice = resolveNeuralVoice(voiceObj, processedText, language);
    const baseRate = parseSignedPct(voiceObj?.profile?.rate, -3);
    const basePitch = parseSignedPct(voiceObj?.profile?.pitch, 0);
    const calmBonus = modelId === 'sonic-calm-hd' ? -4 : 0;

    const rateStr = formatSignedPct(baseRate + emotionMod.rateDelta + calmBonus);
    const rawPitchTotal = basePitch + emotionMod.pitchDelta;
    // Skip tiny pitch warps (< 4%) on Edge neural voices to keep natural human vocal timbre
    const pitchStr = formatSignedPct(Math.abs(rawPitchTotal) < 4 ? 0 : rawPitchTotal);

    const storyText = formatTextWithStoryPauses(
      processedText,
      voiceObj?.profile?.storyPauses !== false && settings.autoStoryPauses !== false
    );
    const chunks = splitTextIntoChunks(storyText, 850);
    const chunkFiles = [];

    for (let i = 0; i < chunks.length; i++) {
      const cPath = path.join(CACHE_DIR, `${id}_c${i}.mp3`);
      await synthesizeEdgeChunk(chunks[i], neuralVoice, rateStr, pitchStr, cPath);
      chunkFiles.push(cPath);
    }

    const joinedRaw = path.join(CACHE_DIR, `${id}_joined.mp3`);
    if (chunkFiles.length === 1) {
      fs.renameSync(chunkFiles[0], joinedRaw);
    } else {
      await concatAudioFiles(chunkFiles, joinedRaw, 350, 24000, 'mp3');
      chunkFiles.forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
    }

    const baseAf = voiceObj?.profile?.af || 'highpass=f=70,acompressor=threshold=-19dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8';
    const combinedAf = emotionMod.extraAf ? `${emotionMod.extraAf},${baseAf}` : baseAf;

    await masterAudioFile({
      rawPath: joinedRaw,
      outPath: finalPath,
      af: combinedAf,
      speed,
      volume,
      sampleRate,
      format: outExt,
    });
    try { fs.unlinkSync(joinedRaw); } catch (_) {}
  }

  const durationSec = await probeDurationSec(finalPath);
  return {
    id,
    filename: finalFilename,
    audioUrl: `/outputs/${finalFilename}`,
    durationSec,
    processedText,
  };
}

module.exports = {
  CACHE_DIR,
  OUTPUTS_DIR,
  generateSpeech,
  concatAudioFiles,
  probeDurationSec,
};
