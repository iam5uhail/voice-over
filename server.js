const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const { prepareAndAnalyzeSample } = require('./lib/voiceAnalyzer');
const {
  getClonedVoices,
  saveClonedVoices,
  getAllVoices,
  findVoiceById,
  getPronunciationDicts,
  savePronunciationDicts,
  getHistory,
  saveHistory,
  getSettings,
  saveSettings,
} = require('./lib/voicesCatalog');
const {
  OUTPUTS_DIR,
  generateSpeech,
  concatAudioFiles,
  probeDurationSec,
} = require('./lib/ttsEngine');

const app = express();
const PORT = Number(process.env.PORT || 3456);
const IS_VERCEL = Boolean(process.env.VERCEL || process.env.NOW_REGION);
const RUNTIME_ROOT = IS_VERCEL ? path.join(os.tmpdir(), 'voice-over') : __dirname;

const PUBLIC_DIR = path.join(__dirname, 'public');
const VOICES_UPLOAD_DIR = path.join(RUNTIME_ROOT, 'uploads', 'voices');
const BUNDLED_VOICES_DIR = path.join(__dirname, 'uploads', 'voices');
const TMP_UPLOAD_DIR = path.join(RUNTIME_ROOT, 'uploads', 'tmp');
try { fs.mkdirSync(VOICES_UPLOAD_DIR, { recursive: true }); } catch (_) {}
try { fs.mkdirSync(TMP_UPLOAD_DIR, { recursive: true }); } catch (_) {}

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(PUBLIC_DIR));
app.use('/outputs', express.static(OUTPUTS_DIR));
app.use('/voice-samples', express.static(VOICES_UPLOAD_DIR));
if (IS_VERCEL && fs.existsSync(BUNDLED_VOICES_DIR)) {
  app.use('/voice-samples', express.static(BUNDLED_VOICES_DIR));
}

app.get('/', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

function buildAudioDataUrlIfSafe(filePath, format) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const size = fs.statSync(filePath).size;
    if (size <= 0 || size > 3.2 * 1024 * 1024) return null;
    const mime = format === 'wav' ? 'audio/wav' : 'audio/mpeg';
    return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
  } catch (_) {
    return null;
  }
}

const upload = multer({
  dest: TMP_UPLOAD_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
});

// List all voices (cloned + curated story library)
app.get('/api/voices', (_req, res) => {
  res.json({
    ok: true,
    voices: getAllVoices(),
  });
});

// Instant Voice Clone & Pro Clone endpoint (accepts audio file upload or mic recording)
app.post('/api/voices/clone', upload.single('sample'), async (req, res) => {
  const tmpFile = req.file?.path;
  try {
    if (!tmpFile) {
      return res.status(400).json({ ok: false, error: 'Please upload or record a voice sample (5–30 seconds works best).' });
    }
    const voiceName = String(req.body.name || '').trim() || `Cloned Narrator ${new Date().toLocaleTimeString()}`;
    const preferredLang = String(req.body.language || 'auto').trim();
    const description = String(req.body.description || '').trim();
    const startSec = req.body.startSec !== undefined && req.body.startSec !== '' ? Number(req.body.startSec) : null;
    const durationSec = req.body.durationSec !== undefined && req.body.durationSec !== '' ? Number(req.body.durationSec) : 25;
    const cloneMode = String(req.body.mode || 'instant');

    const id = `clone_${crypto.randomBytes(6).toString('hex')}`;
    const sampleFilename = `${id}.wav`;
    const sampleDest = path.join(VOICES_UPLOAD_DIR, sampleFilename);

    const analysis = await prepareAndAnalyzeSample(tmpFile, sampleDest, {
      startSec,
      durationSec,
      preferredLang,
    });

    const newVoice = {
      id,
      name: voiceName,
      tag: cloneMode === 'pro' ? 'Pro Voice Clone' : 'Instant Voice Clone',
      language: preferredLang === 'en' ? 'English (US)' : (preferredLang === 'en-in' ? 'English (India)' : (preferredLang === 'hi' ? 'Hindi (हिन्दी)' : 'Multilingual (Auto)')),
      langCode: preferredLang,
      gender: analysis.gender === 'female' ? 'Female' : 'Male',
      category: 'Cloned',
      description: description || `${analysis.characterTag} · ${analysis.medianF0} Hz · ${analysis.profile.warmth} / ${analysis.profile.pace}`,
      isCloned: true,
      cloneMode,
      sampleFile: sampleFilename,
      sampleUrl: `/voice-samples/${sampleFilename}`,
      sampleDuration: analysis.duration,
      analysis: {
        medianF0: analysis.medianF0,
        warmth: analysis.profile.warmth,
        pace: analysis.profile.pace,
        syllablesPerSec: analysis.syllablesPerSec,
        waveform: analysis.waveform,
      },
      profile: analysis.profile,
      createdAt: new Date().toISOString(),
    };

    const existing = getClonedVoices();
    existing.unshift(newVoice);
    saveClonedVoices(existing);

    res.json({ ok: true, voice: newVoice });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Voice cloning failed' });
  } finally {
    if (tmpFile && fs.existsSync(tmpFile)) {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }
  }
});

// Delete a cloned voice
app.delete('/api/voices/:id', (req, res) => {
  const id = req.params.id;
  const existing = getClonedVoices();
  const target = existing.find((v) => v.id === id);
  if (!target) {
    return res.status(404).json({ ok: false, error: 'Cloned voice not found' });
  }
  const updated = existing.filter((v) => v.id !== id);
  saveClonedVoices(updated);
  if (target.sampleFile) {
    const fPath = path.join(VOICES_UPLOAD_DIR, target.sampleFile);
    try { if (fs.existsSync(fPath)) fs.unlinkSync(fPath); } catch (_) {}
  }
  res.json({ ok: true });
});

// Text-to-Speech generation endpoint
app.post('/api/tts', async (req, res) => {
  try {
    const {
      transcript,
      voice_id,
      model_id = 'sonic-story-local',
      language = 'auto',
      sample_rate = 44100,
      generation_config = {},
      pronunciation_dict_id = '',
      output_format = 'mp3',
    } = req.body || {};

    if (!transcript || !String(transcript).trim()) {
      return res.status(400).json({ ok: false, error: 'Write something to say first.' });
    }

    const voiceObj = findVoiceById(voice_id);
    const dicts = getPronunciationDicts();
    const dictObj = pronunciation_dict_id ? dicts.find((d) => d.id === pronunciation_dict_id) : null;
    const settings = getSettings();

    const speed = Number(generation_config.speed ?? 1.0);
    const volume = Number(generation_config.volume ?? 1.0);
    const emotion = String(generation_config.emotion || 'neutral');

    const result = await generateSpeech({
      text: String(transcript),
      voiceObj,
      modelId: model_id,
      language,
      sampleRate: Number(sample_rate) || 44100,
      speed,
      volume,
      emotion,
      pronunciationDict: dictObj,
      settings,
      outputFormat: output_format,
    });

    const outPath = path.join(OUTPUTS_DIR, result.filename);
    const audioDataUrl = IS_VERCEL ? buildAudioDataUrlIfSafe(outPath, output_format) : null;

    const historyEntry = {
      id: result.id,
      transcript: String(transcript).slice(0, 300),
      fullTranscript: String(transcript),
      voiceId: voiceObj.id,
      voiceName: voiceObj.name,
      modelId: model_id,
      language,
      sampleRate: Number(sample_rate) || 44100,
      speed,
      volume,
      emotion,
      audioUrl: result.audioUrl,
      audioDataUrl,
      filename: result.filename,
      durationSec: result.durationSec,
      createdAt: new Date().toISOString(),
    };

    const history = getHistory();
    history.unshift(historyEntry);
    saveHistory(history);

    res.json({ ok: true, item: historyEntry });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Generation failed' });
  }
});

// Multi-scene Story Narration batch generator & full story MP3 stitcher
app.post('/api/story/generate', async (req, res) => {
  try {
    const {
      title = 'My Story',
      scenes = [],
      model_id = 'sonic-story-local',
      language = 'auto',
      sample_rate = 44100,
      pause_ms = 700,
      pronunciation_dict_id = '',
      output_format = 'mp3',
    } = req.body || {};

    const validScenes = Array.isArray(scenes)
      ? scenes.filter((s) => s && String(s.text || '').trim().length > 0)
      : [];

    if (!validScenes.length) {
      return res.status(400).json({ ok: false, error: 'Add at least one story scene with narration text.' });
    }

    const dicts = getPronunciationDicts();
    const dictObj = pronunciation_dict_id ? dicts.find((d) => d.id === pronunciation_dict_id) : null;
    const settings = getSettings();

    const sceneResults = [];
    const filePaths = [];

    for (let i = 0; i < validScenes.length; i++) {
      const sc = validScenes[i];
      const voiceObj = findVoiceById(sc.voice_id);
      const gen = await generateSpeech({
        text: String(sc.text),
        voiceObj,
        modelId: model_id,
        language: sc.language || language,
        sampleRate: Number(sample_rate) || 44100,
        speed: Number(sc.speed ?? 1.0),
        volume: Number(sc.volume ?? 1.0),
        emotion: String(sc.emotion || 'warm'),
        pronunciationDict: dictObj,
        settings,
        outputFormat: output_format,
      });
      sceneResults.push({
        index: i + 1,
        voiceName: voiceObj.name,
        audioUrl: gen.audioUrl,
        durationSec: gen.durationSec,
      });
      filePaths.push(path.join(OUTPUTS_DIR, gen.filename));
    }

    const ext = output_format === 'wav' ? 'wav' : 'mp3';
    const safeTitle = String(title).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'story';
    const mergedFilename = `${safeTitle}_${Date.now()}.${ext}`;
    const mergedPath = path.join(OUTPUTS_DIR, mergedFilename);

    await concatAudioFiles(filePaths, mergedPath, Number(pause_ms) || 700, Number(sample_rate) || 44100, ext);
    const totalDurationSec = await probeDurationSec(mergedPath);

    const historyEntry = {
      id: `story_${Date.now()}`,
      transcript: `[Full Story: ${title}] (${validScenes.length} scenes)`,
      voiceId: validScenes[0].voice_id,
      voiceName: `${title} (${validScenes.length} scenes)`,
      modelId: model_id,
      language,
      sampleRate: Number(sample_rate) || 44100,
      speed: 1.0,
      volume: 1.0,
      emotion: 'warm',
      audioUrl: `/outputs/${mergedFilename}`,
      filename: mergedFilename,
      durationSec: totalDurationSec,
      createdAt: new Date().toISOString(),
    };
    const history = getHistory();
    history.unshift(historyEntry);
    saveHistory(history);

    const mergedDataUrl = IS_VERCEL ? buildAudioDataUrlIfSafe(mergedPath, ext) : null;

    res.json({
      ok: true,
      mergedUrl: `/outputs/${mergedFilename}`,
      mergedDataUrl,
      mergedFilename,
      totalDurationSec,
      scenes: sceneResults,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Story generation failed' });
  }
});

// History CRUD
app.get('/api/history', (_req, res) => {
  res.json({ ok: true, history: getHistory() });
});

app.delete('/api/history/:id', (req, res) => {
  const id = req.params.id;
  const list = getHistory();
  const target = list.find((h) => h.id === id);
  saveHistory(list.filter((h) => h.id !== id));
  if (target?.filename) {
    try {
      const p = path.join(OUTPUTS_DIR, target.filename);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) {}
  }
  res.json({ ok: true });
});

// Pronunciation Dictionaries CRUD
app.get('/api/pronunciations', (_req, res) => {
  res.json({ ok: true, dictionaries: getPronunciationDicts() });
});

app.post('/api/pronunciations', (req, res) => {
  const { name, description = '', rules = [] } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ ok: false, error: 'Dictionary name is required' });
  }
  const cleanRules = (Array.isArray(rules) ? rules : [])
    .filter((r) => r && String(r.from || '').trim() && String(r.to || '').trim())
    .map((r) => ({ from: String(r.from).trim(), to: String(r.to).trim() }));

  const dict = {
    id: `dict_${crypto.randomBytes(4).toString('hex')}`,
    name: String(name).trim(),
    description: String(description).trim(),
    rules: cleanRules,
    createdAt: new Date().toISOString(),
  };
  const dicts = getPronunciationDicts();
  dicts.unshift(dict);
  savePronunciationDicts(dicts);
  res.json({ ok: true, dictionary: dict });
});

app.delete('/api/pronunciations/:id', (req, res) => {
  const id = req.params.id;
  const updated = getPronunciationDicts().filter((d) => d.id !== id);
  savePronunciationDicts(updated);
  res.json({ ok: true });
});

// Settings & Colab Neural Engine Bridge
app.get('/api/settings', (_req, res) => {
  res.json({ ok: true, settings: getSettings() });
});

app.post('/api/settings', (req, res) => {
  const saved = saveSettings(req.body || {});
  res.json({ ok: true, settings: saved });
});

app.post('/api/settings/test-colab', async (req, res) => {
  const url = String(req.body?.colabUrl || getSettings().colabUrl || '').replace(/\/+$/, '');
  if (!url) return res.status(400).json({ ok: false, error: 'Enter your Colab tunnel URL first.' });
  try {
    const resp = await fetch(`${url}/health`, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    res.json({ ok: true, health: data });
  } catch (err) {
    res.status(502).json({ ok: false, error: `Could not reach Colab server: ${err.message}` });
  }
});

if (!IS_VERCEL && require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n🎙️  Voice Over Studio (Cartesia-style) running at: http://localhost:${PORT}\n`);
  });
}

module.exports = app;
