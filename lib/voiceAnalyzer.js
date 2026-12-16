const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let ffmpegStaticPath = null;
try {
  ffmpegStaticPath = require('ffmpeg-static');
} catch (_) {
  ffmpegStaticPath = null;
}

function getFfmpegBin() {
  if (ffmpegStaticPath && fs.existsSync(ffmpegStaticPath)) {
    return ffmpegStaticPath;
  }
  return 'ffmpeg';
}

function execFfmpeg(args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    execFile(getFfmpegBin(), args, { timeout: timeoutMs, maxBuffer: 25 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(stderr || err.message));
      }
      resolve({ stdout, stderr });
    });
  });
}

function decodePcm16k(inputPath, startSec = null, durationSec = 25) {
  return new Promise((resolve, reject) => {
    const args = ['-y'];
    if (startSec !== null && Number.isFinite(startSec) && startSec >= 0) {
      args.push('-ss', String(startSec));
    }
    args.push('-i', inputPath);
    if (durationSec && durationSec > 0) {
      args.push('-t', String(durationSec));
    }
    args.push('-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1');

    execFile(getFfmpegBin(), args, { encoding: 'buffer', maxBuffer: 20 * 1024 * 1024, timeout: 30000 }, (err, stdout, stderr) => {
      if (err && (!stdout || stdout.length < 3200)) {
        return reject(new Error(stderr ? stderr.toString('utf8') : err.message));
      }
      const count = Math.floor(stdout.length / 4);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = stdout.readFloatLE(i * 4);
      }
      resolve(samples);
    });
  });
}

/**
 * Autocorrelation pitch estimator (F0 Hz) over 30ms frames across voiced segments.
 */
function estimatePitchAndDynamics(samples, sampleRate = 16000) {
  const frameSize = 480; // 30 ms
  const hopSize = 240;   // 15 ms
  const minLag = Math.floor(sampleRate / 340); // 340 Hz max
  const maxLag = Math.floor(sampleRate / 65);  // 65 Hz min

  const frameEnergies = [];
  const f0Values = [];
  const zcrValues = [];

  for (let start = 0; start + frameSize < samples.length; start += hopSize) {
    let energy = 0;
    let zcr = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = samples[start + i];
      energy += s * s;
      if (i > 0 && ((samples[start + i - 1] >= 0 && s < 0) || (samples[start + i - 1] < 0 && s >= 0))) {
        zcr++;
      }
    }
    const rms = Math.sqrt(energy / frameSize);
    frameEnergies.push(rms);

    if (rms < 0.015) continue; // unvoiced / silence
    zcrValues.push(zcr / frameSize);

    // Normalized autocorrelation
    let bestLag = -1;
    let bestCorr = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0;
      let denA = 0;
      let denB = 0;
      for (let i = 0; i < frameSize - lag; i++) {
        const a = samples[start + i];
        const b = samples[start + i + lag];
        num += a * b;
        denA += a * a;
        denB += b * b;
      }
      const corr = num / (Math.sqrt(denA * denB) + 1e-9);
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }

    if (bestCorr > 0.52 && bestLag > 0) {
      const f0 = sampleRate / bestLag;
      if (f0 >= 65 && f0 <= 330) {
        f0Values.push(f0);
      }
    }
  }

  f0Values.sort((a, b) => a - b);
  const medianF0 = f0Values.length > 0
    ? f0Values[Math.floor(f0Values.length / 2)]
    : 135;

  const avgZcr = zcrValues.length > 0
    ? zcrValues.reduce((a, b) => a + b, 0) / zcrValues.length
    : 0.08;

  const voicedRatio = frameEnergies.length > 0
    ? frameEnergies.filter((e) => e >= 0.018).length / frameEnergies.length
    : 0.65;

  // Syllable/onset rate heuristic from smoothed energy peaks
  let peaks = 0;
  let above = false;
  const meanE = frameEnergies.reduce((a, b) => a + b, 0) / Math.max(1, frameEnergies.length);
  const thresh = Math.max(0.02, meanE * 1.15);
  for (let i = 1; i < frameEnergies.length - 1; i++) {
    const e = frameEnergies[i];
    if (!above && e > thresh && e >= frameEnergies[i - 1] && e >= frameEnergies[i + 1]) {
      peaks++;
      above = true;
    } else if (above && e < thresh * 0.72) {
      above = false;
    }
  }
  const activeSeconds = Math.max(0.5, (samples.length / sampleRate) * Math.max(0.25, voicedRatio));
  const syllablesPerSec = Number((peaks / activeSeconds).toFixed(2));

  // Waveform preview bars (64 normalized bins)
  const bars = [];
  const step = Math.max(1, Math.floor(samples.length / 64));
  let maxBar = 0.001;
  for (let b = 0; b < 64; b++) {
    const sIdx = b * step;
    let peak = 0;
    for (let j = 0; j < step && sIdx + j < samples.length; j++) {
      const av = Math.abs(samples[sIdx + j]);
      if (av > peak) peak = av;
    }
    bars.push(peak);
    if (peak > maxBar) maxBar = peak;
  }
  const waveform = bars.map((v) => Math.max(8, Math.round((v / maxBar) * 100)));

  return {
    medianF0: Math.round(medianF0),
    avgZcr: Number(avgZcr.toFixed(3)),
    voicedRatio: Number(voicedRatio.toFixed(2)),
    syllablesPerSec,
    waveform,
  };
}

/**
 * Cleanly trims, denoises, normalizes, and saves a 24kHz mono WAV reference clip for cloning,
 * then computes an acoustic profile matching pitch, warmth EQ, and storytelling cadence.
 */
async function prepareAndAnalyzeSample(rawPath, outWavPath, options = {}) {
  const { startSec = null, durationSec = 25, preferredLang = 'auto' } = options;

  const args = ['-y'];
  if (startSec !== null && Number(startSec) > 0) {
    args.push('-ss', String(Number(startSec)));
  }
  args.push('-i', rawPath);
  if (durationSec && Number(durationSec) > 0) {
    args.push('-t', String(Math.min(45, Math.max(3, Number(durationSec)))));
  }
  // Light noise & silence cleanup + standard 24kHz mono WAV for Chatterbox/XTTS compatibility
  args.push(
    '-vn',
    '-af', 'highpass=f=70,lowpass=f=10500,silenceremove=start_periods=1:start_duration=0.1:start_threshold=-45dB,loudnorm=I=-16:TP=-1.5:LRA=9',
    '-ac', '1',
    '-ar', '24000',
    '-c:a', 'pcm_s16le',
    outWavPath
  );
  await execFfmpeg(args);

  const samples = await decodePcm16k(outWavPath, null, 30);
  const duration = Number((samples.length / 16000).toFixed(2));
  const stats = estimatePitchAndDynamics(samples, 16000);

  const isFemale = stats.medianF0 >= 165;
  const gender = isFemale ? 'female' : 'male';
  const isWarm = stats.avgZcr < 0.085;
  const isCalm = stats.syllablesPerSec <= 3.3 || stats.voicedRatio < 0.72;

  // Choose closest neural base speaker by language & register
  let neuralVoice = 'hi-IN-MadhurNeural';
  let baseF0 = 122;
  if (preferredLang === 'en-us' || preferredLang === 'en') {
    neuralVoice = isFemale ? 'en-US-AvaMultilingualNeural' : (isWarm ? 'en-US-AndrewMultilingualNeural' : 'en-US-BrianMultilingualNeural');
    baseF0 = isFemale ? 205 : 118;
  } else if (preferredLang === 'en-in') {
    neuralVoice = isFemale ? 'en-IN-NeerjaNeural' : 'en-IN-PrabhatNeural';
    baseF0 = isFemale ? 200 : 122;
  } else {
    // Auto / Hindi / Multilingual
    neuralVoice = isFemale ? 'hi-IN-SwaraNeural' : 'hi-IN-MadhurNeural';
    baseF0 = isFemale ? 202 : 124;
  }

  // Clamp pitch shift gently (-8% to +8%); ignore tiny shifts (< 4%) so neural timbre stays natural and non-cartoonish
  const rawPitchPct = Math.round(((stats.medianF0 - baseF0) / baseF0) * 50);
  const clampedPitch = Math.max(-8, Math.min(8, rawPitchPct));
  const pitchPct = Math.abs(clampedPitch) < 4 ? 0 : clampedPitch;
  const pitchStr = `${pitchPct >= 0 ? '+' : ''}${pitchPct}%`;

  // Natural calm story pace without over-slowing (heavy negative rates make neural voices sound slurred/robotic)
  const ratePct = isCalm ? -4 : (stats.syllablesPerSec > 4.2 ? 0 : -2);
  const rateStr = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;

  // Warm studio narrator EQ: add chest warmth and tame harsh nasal 3–4 kHz frequencies (never boost 3.1 kHz)
  const lowGain = isWarm ? '3.0' : '2.2';
  const lowFreq = isFemale ? '230' : '145';
  const highGain = '-1.8';
  const af = `highpass=f=68,equalizer=f=${lowFreq}:width_type=h:width=130:g=${lowGain},equalizer=f=3400:width_type=h:width=1500:g=${highGain},lowpass=f=7800,acompressor=threshold=-19dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8`;

  const characterTag = isFemale
    ? (isCalm ? 'Warm Calm Female Narrator' : 'Expressive Female Storyteller')
    : (stats.medianF0 < 115 ? 'Deep Heavy Narrator' : (isCalm ? 'Calm Smooth Male Narrator' : 'Warm Storyteller'));

  return {
    duration,
    gender,
    medianF0: stats.medianF0,
    avgZcr: stats.avgZcr,
    voicedRatio: stats.voicedRatio,
    syllablesPerSec: stats.syllablesPerSec,
    waveform: stats.waveform,
    characterTag,
    profile: {
      neuralVoice,
      pitch: pitchStr,
      rate: rateStr,
      af,
      storyPauses: isCalm,
      warmth: isWarm ? 'Warm' : 'Crisp',
      pace: isCalm ? 'Relaxed' : 'Steady',
    },
  };
}

module.exports = {
  getFfmpegBin,
  execFfmpeg,
  prepareAndAnalyzeSample,
};
