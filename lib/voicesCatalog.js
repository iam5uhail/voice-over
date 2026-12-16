const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_VERCEL = Boolean(process.env.VERCEL || process.env.NOW_REGION);
const BUNDLED_DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_DIR = IS_VERCEL
  ? path.join(os.tmpdir(), 'voice-over', 'data')
  : BUNDLED_DATA_DIR;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}

// Seed bundled JSON files into /tmp on Vercel cold starts
if (IS_VERCEL && fs.existsSync(BUNDLED_DATA_DIR)) {
  for (const name of ['cloned_voices.json', 'pronunciation_dicts.json', 'settings.json']) {
    const src = path.join(BUNDLED_DATA_DIR, name);
    const dst = path.join(DATA_DIR, name);
    try {
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
      }
    } catch (_) {}
  }
}

const FILES = {
  clonedVoices: path.join(DATA_DIR, 'cloned_voices.json'),
  pronunciations: path.join(DATA_DIR, 'pronunciation_dicts.json'),
  history: path.join(DATA_DIR, 'history.json'),
  settings: path.join(DATA_DIR, 'settings.json'),
  stories: path.join(DATA_DIR, 'stories.json'),
};

const LIBRARY_VOICES = [
  {
    id: 'a5136bf9-224c-4d76-b823-52bd5efcffcc',
    name: 'Jameson — Easygoing Storyteller',
    tag: 'Easygoing Support',
    language: 'English (US)',
    langCode: 'en',
    gender: 'Male',
    category: 'Storytelling',
    description: 'Warm, grounded, relaxed conversational male voice suited for long-form stories and audiobooks.',
    isCloned: false,
    profile: {
      neuralVoice: 'en-US-AndrewMultilingualNeural',
      pitch: '-2%',
      rate: '-6%',
      storyPauses: true,
      af: 'highpass=f=70,equalizer=f=160:width_type=h:width=130:g=2.6,equalizer=f=3200:width_type=h:width=1400:g=1.2,lowpass=f=8500,acompressor=threshold=-19dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-viraj-narrator',
    name: 'Viraj — Calm Hindi Kahani Narrator',
    tag: 'Story Narrator',
    language: 'Hindi (हिन्दी)',
    langCode: 'hi',
    gender: 'Male',
    category: 'Storytelling',
    description: 'Deep, calm, unhurried male Hindi narrator crafted to eliminate fast robotic delivery.',
    isCloned: false,
    profile: {
      neuralVoice: 'hi-IN-MadhurNeural',
      pitch: '-5%',
      rate: '-12%',
      storyPauses: true,
      af: 'highpass=f=65,equalizer=f=135:width_type=h:width=120:g=3.4,equalizer=f=240:width_type=h:width=140:g=1.6,equalizer=f=3000:width_type=h:width=1400:g=1.2,lowpass=f=7600,acompressor=threshold=-20dB:ratio=2:attack=15:release=170,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-swara-kahani',
    name: 'Ananya — Soothing Hindi Storyteller',
    tag: 'Bedtime & Moral Stories',
    language: 'Hindi (हिन्दी)',
    langCode: 'hi',
    gender: 'Female',
    category: 'Storytelling',
    description: 'Gentle, affectionate, crystal-clear female Hindi storyteller ideal for moral & family stories.',
    isCloned: false,
    profile: {
      neuralVoice: 'hi-IN-SwaraNeural',
      pitch: '-1%',
      rate: '-8%',
      storyPauses: true,
      af: 'highpass=f=80,equalizer=f=240:width_type=h:width=160:g=2.5,equalizer=f=4000:width_type=h:width=1600:g=-1.8,lowpass=f=7600,acompressor=threshold=-20dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-prabhat-doc',
    name: 'Kabir — Documentary Deep Baritone',
    tag: 'Documentary & Mystery',
    language: 'English (India) / Hinglish',
    langCode: 'en-in',
    gender: 'Male',
    category: 'Documentary',
    description: 'Rich resonant Indian-English narrator with authoritative pacing for history & suspense tales.',
    isCloned: false,
    profile: {
      neuralVoice: 'en-IN-PrabhatNeural',
      pitch: '-6%',
      rate: '-9%',
      storyPauses: true,
      af: 'highpass=f=65,equalizer=f=145:width_type=h:width=120:g=3.2,equalizer=f=3100:width_type=h:width=1400:g=1.5,lowpass=f=7800,acompressor=threshold=-19dB:ratio=2.1:attack=15:release=165,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-neerja-warm',
    name: 'Meera — Expressive Audiobook Voice',
    tag: 'Audiobook & Podcast',
    language: 'English (India) / Hinglish',
    langCode: 'en-in',
    gender: 'Female',
    category: 'Audiobook',
    description: 'Smooth Indian-English female narrator with natural clarity and balanced pacing.',
    isCloned: false,
    profile: {
      neuralVoice: 'en-IN-NeerjaExpressiveNeural',
      pitch: '+0%',
      rate: '-5%',
      storyPauses: true,
      af: 'highpass=f=80,equalizer=f=230:width_type=h:width=150:g=2.2,equalizer=f=3600:width_type=h:width=1500:g=-1.4,lowpass=f=8000,acompressor=threshold=-19dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-ava-multilingual',
    name: 'Clara — Smooth Expressive Companion',
    tag: 'Multilingual & Calm',
    language: 'Multilingual (EN/HI)',
    langCode: 'auto',
    gender: 'Female',
    category: 'Companion',
    description: 'Natural, empathetic multilingual voice that smoothly transitions across English & Hindi phrases.',
    isCloned: false,
    profile: {
      neuralVoice: 'en-US-AvaMultilingualNeural',
      pitch: '-1%',
      rate: '-5%',
      storyPauses: true,
      af: 'highpass=f=80,equalizer=f=235:width_type=h:width=150:g=2.4,equalizer=f=3600:width_type=h:width=1600:g=-1.5,lowpass=f=8400,acompressor=threshold=-19dB:ratio=2:attack=15:release=160,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-brian-host',
    name: 'Marcus — Studio Podcast Host',
    tag: 'Podcast & Drama',
    language: 'English (US)',
    langCode: 'en',
    gender: 'Male',
    category: 'Podcast',
    description: 'Crisp close-mic studio presence with warm chest tone for podcasts and thrillers.',
    isCloned: false,
    profile: {
      neuralVoice: 'en-US-BrianMultilingualNeural',
      pitch: '-3%',
      rate: '-3%',
      storyPauses: false,
      af: 'highpass=f=68,equalizer=f=150:width_type=h:width=120:g=3.0,equalizer=f=3400:width_type=h:width=1500:g=1.8,lowpass=f=8600,acompressor=threshold=-18dB:ratio=2.2:attack=12:release=140,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
  {
    id: 'lib-dada-elder',
    name: 'Dadaji — Wise Village Elder',
    tag: 'Character Voice',
    language: 'Hindi (हिन्दी)',
    langCode: 'hi',
    gender: 'Male',
    category: 'Character',
    description: 'Aged, deep, unhurried grandfather character voice for traditional folk tales.',
    isCloned: false,
    profile: {
      neuralVoice: 'hi-IN-MadhurNeural',
      pitch: '-8%',
      rate: '-13%',
      storyPauses: true,
      af: 'highpass=f=65,equalizer=f=130:width_type=h:width=110:g=3.4,equalizer=f=3400:width_type=h:width=1500:g=-2.0,lowpass=f=6500,acompressor=threshold=-20dB:ratio=2.1:attack=15:release=170,loudnorm=I=-16:TP=-1.5:LRA=8',
    },
  },
];

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function getClonedVoices() {
  return readJson(FILES.clonedVoices, []);
}

function saveClonedVoices(list) {
  writeJson(FILES.clonedVoices, list);
}

function getAllVoices() {
  const cloned = getClonedVoices();
  return [...cloned, ...LIBRARY_VOICES];
}

function findVoiceById(voiceId) {
  const all = getAllVoices();
  return all.find((v) => v.id === voiceId) || LIBRARY_VOICES[0];
}

function getPronunciationDicts() {
  const existing = readJson(FILES.pronunciations, null);
  if (existing) return existing;
  const seed = [
    {
      id: 'dict-hindi-story-default',
      name: 'Hindi Storyteller Essentials',
      description: 'Natural pronunciation fixes for common story & Hinglish words',
      rules: [
        { from: 'AI', to: 'ए आई' },
        { from: 'etc.', to: 'इत्यादि' },
        { from: 'Dr.', to: 'डॉक्टर' },
        { from: 'Mr.', to: 'मिस्टर' },
      ],
      createdAt: new Date().toISOString(),
    },
  ];
  writeJson(FILES.pronunciations, seed);
  return seed;
}

function savePronunciationDicts(list) {
  writeJson(FILES.pronunciations, list);
}

function getHistory() {
  return readJson(FILES.history, []);
}

function saveHistory(list) {
  writeJson(FILES.history, list.slice(0, 120));
}

function getSettings() {
  const defaults = {
    colabUrl: '',
    colabEngine: 'chatterbox',
    geminiApiKey: '',
    exaggeration: 0.28,
    cfgWeight: 0.38,
    temperature: 0.35,
    defaultSampleRate: 44100,
    autoStoryPauses: true,
  };
  return { ...defaults, ...readJson(FILES.settings, {}) };
}

function saveSettings(next) {
  const merged = { ...getSettings(), ...next };
  writeJson(FILES.settings, merged);
  return merged;
}

module.exports = {
  DATA_DIR,
  LIBRARY_VOICES,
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
};
