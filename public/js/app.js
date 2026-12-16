const STATE = {
  voices: [],
  history: [],
  dicts: [],
  settings: {},
  selectedVoiceId: '',
  cloneFile: null,
  micRecorder: null,
  micChunks: [],
  storyScenes: [
    { voice_id: 'lib-viraj-narrator', speed: 0.95, emotion: 'warm', text: 'एक समय की बात है, एक शांत से गाँव में एक बुद्धिमान किसान रहता था।' },
    { voice_id: 'lib-swara-kahani', speed: 1.0, emotion: 'calm', text: 'हर सुबह वह चिड़ियों के मधुर गीत सुनकर अपने खेतों की ओर निकल पड़ता था।' },
  ],
};

const PRESET_TEXTS = {
  companion: "Hey there! Take a deep breath — I'm right here with you. Tell me what kind of story we're bringing to life today.",
  joke: 'Why do storytellers love late nights? Because every shadow turns into a plot twist before sunrise!',
  podcast: 'Welcome back to Late Night Stories. Today we uncover a tale whispered across three generations — settle in, and listen closely.',
  hindi_story: 'रात का सन्नाटा गहराता जा रहा था। [pause] पुराने बरगद के नीचे बैठा मुसाफ़िर अपनी कहानी सुनाने ही वाला था कि हवा तेज़ चलने लगी।',
  sad: 'The rain tapped softly against the old windowpane. He looked back at the empty room one last time, knowing nothing would ever feel quite the same again.',
};

function showToast(msg, type = 'success') {
  const el = document.getElementById('toast_box');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.className = 'toast hidden'; }, 4000);
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function switchView(viewName) {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `view_${viewName}`);
  });
  if (viewName === 'library') renderVoiceLibrary();
  if (viewName === 'story') renderStoryScenes();
  if (viewName === 'pronunciation') renderPronunciationList();
  if (viewName === 'home') updateHomeStats();
}

function updateSliderReadouts() {
  const spd = Number(document.getElementById('cfg_speed').value || 1).toFixed(2);
  const vol = Number(document.getElementById('cfg_volume').value || 1).toFixed(2);
  document.getElementById('val_speed').textContent = `${spd}x`;
  document.getElementById('val_volume').textContent = `${vol}x`;
}

function insertPreset(key) {
  const area = document.getElementById('tts_transcript');
  area.value = PRESET_TEXTS[key] || '';
  if (key === 'hindi_story') {
    document.getElementById('tts_language').value = 'hi';
  }
  area.focus();
}

function populateVoiceSelects() {
  const sel = document.getElementById('voice_select');
  const prev = STATE.selectedVoiceId || sel.value;
  sel.innerHTML = '';

  const cloned = STATE.voices.filter((v) => v.isCloned);
  const lib = STATE.voices.filter((v) => !v.isCloned);

  if (cloned.length) {
    const grp = document.createElement('optgroup');
    grp.label = 'Cloned Voices';
    cloned.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `🎙️ ${v.name}`;
      grp.appendChild(opt);
    });
    sel.appendChild(grp);
  }

  const grpLib = document.createElement('optgroup');
  grpLib.label = 'Story & Narrator Library';
  lib.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = `${v.name}`;
    grpLib.appendChild(opt);
  });
  sel.appendChild(grpLib);

  const exists = STATE.voices.some((v) => v.id === prev);
  STATE.selectedVoiceId = exists ? prev : (STATE.voices[0]?.id || '');
  sel.value = STATE.selectedVoiceId;
  onVoiceSelected();
}

function onVoiceSelected() {
  const id = document.getElementById('voice_select').value;
  STATE.selectedVoiceId = id;
  const v = STATE.voices.find((x) => x.id === id);
  if (!v) return;

  document.getElementById('topbar_voice_name').textContent = v.name;
  const metaEl = document.getElementById('selected_voice_meta');
  const extra = v.isCloned && v.analysis
    ? `Cloned · ${v.analysis.medianF0} Hz · ${v.analysis.warmth} · ${v.sampleDuration}s sample`
    : `${v.language} · ${v.gender} · ${v.tag}`;
  metaEl.innerHTML = `<div>${escapeHtml(extra)}</div><div style="margin-top:3px; opacity:0.85;">${escapeHtml(v.description)}</div>`;
}

function toggleHistoryDrawer() {
  document.getElementById('history_drawer').classList.toggle('open');
}

function renderHistory() {
  document.getElementById('history_count').textContent = STATE.history.length;
  const listEl = document.getElementById('history_list');
  if (!STATE.history.length) {
    listEl.innerHTML = '<div style="padding:14px; color:#8b94a5; font-size:12px;">No generations yet. Enter text above and click Generate.</div>';
    return;
  }
  listEl.innerHTML = STATE.history.map((item) => `
    <div class="history-item">
      <div class="history-item-meta">
        <div class="history-item-text">${escapeHtml(item.transcript)}</div>
        <div class="history-item-sub">${escapeHtml(item.voiceName)} · ${item.speed}x · ${item.emotion || 'neutral'} · ${item.durationSec || 0}s</div>
      </div>
      <audio controls src="${item.audioDataUrl || item.audioUrl}"></audio>
      <a class="btn-outline-sm" href="${item.audioDataUrl || item.audioUrl}" download="${escapeHtml(item.filename)}">↓</a>
      <button class="btn-outline-sm" onclick="deleteHistory('${item.id}')" title="Delete">✕</button>
    </div>
  `).join('');
}

async function deleteHistory(id) {
  await fetch(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
  STATE.history = STATE.history.filter((h) => h.id !== id);
  renderHistory();
  updateHomeStats();
}

async function handleGenerate() {
  const transcript = document.getElementById('tts_transcript').value.trim();
  if (!transcript) {
    showToast('Please write or paste some text to speak.', 'error');
    return;
  }

  const btn = document.getElementById('btn_generate');
  const btnTxt = document.getElementById('btn_generate_text');
  btn.disabled = true;
  btnTxt.textContent = 'Generating...';

  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript,
        voice_id: document.getElementById('voice_select').value,
        model_id: document.getElementById('model_id').value,
        language: document.getElementById('tts_language').value,
        sample_rate: Number(document.getElementById('sample_rate').value),
        output_format: document.getElementById('tts_format').value,
        pronunciation_dict_id: document.getElementById('pronunciation_dict_id').value,
        generation_config: {
          speed: Number(document.getElementById('cfg_speed').value),
          volume: Number(document.getElementById('cfg_volume').value),
          emotion: document.getElementById('cfg_emotion').value,
        },
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Generation failed');

    const item = data.item;
    STATE.history.unshift(item);
    renderHistory();
    updateHomeStats();

    const bar = document.getElementById('now_playing_bar');
    const player = document.getElementById('main_audio_player');
    document.getElementById('np_title').textContent = item.voiceName;
    document.getElementById('np_duration').textContent = `${item.durationSec}s`;
    const srcUrl = item.audioDataUrl || item.audioUrl;
    const dl = document.getElementById('np_download');
    dl.href = srcUrl;
    dl.download = item.filename;
    player.src = srcUrl;
    bar.classList.remove('hidden');
    player.play().catch(() => {});
    showToast('Voice over generated!');
  } catch (err) {
    showToast(err.message || 'Failed to generate audio', 'error');
  } finally {
    btn.disabled = false;
    btnTxt.textContent = 'Generate';
  }
}

// Instant Voice Clone
function setupCloneDropZone() {
  const dz = document.getElementById('clone_drop_zone');
  if (!dz) return;
  ['dragenter', 'dragover'].forEach((ev) => {
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); });
  });
  dz.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.[0]) onCloneFileSelected(e.dataTransfer.files[0]);
  });
}

function onCloneFileSelected(file) {
  if (!file) return;
  STATE.cloneFile = file;
  document.getElementById('clone_file_label').textContent = `Selected: ${file.name} (${(file.size / 1024).toFixed(0)} KB)`;
  const preview = document.getElementById('clone_sample_preview');
  preview.src = URL.createObjectURL(file);
  preview.classList.remove('hidden');
  if (!document.getElementById('clone_name').value.trim()) {
    document.getElementById('clone_name').value = file.name.replace(/\.[^.]+$/, '').slice(0, 32);
  }
}

async function toggleMicRecord() {
  const btn = document.getElementById('btn_record_mic');
  const status = document.getElementById('mic_status');

  if (STATE.micRecorder && STATE.micRecorder.state === 'recording') {
    STATE.micRecorder.stop();
    btn.textContent = '● Record Microphone';
    status.textContent = 'Processing mic audio...';
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    STATE.micChunks = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size > 0) STATE.micChunks.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(STATE.micChunks, { type: 'audio/webm' });
      const file = new File([blob], `mic_clone_${Date.now()}.webm`, { type: 'audio/webm' });
      onCloneFileSelected(file);
      status.textContent = 'Mic recording ready!';
    };
    rec.start();
    STATE.micRecorder = rec;
    btn.textContent = '■ Stop Recording';
    status.textContent = 'Recording... speak naturally for 8–20 seconds';
  } catch (err) {
    showToast('Microphone access denied or unavailable.', 'error');
  }
}

async function submitCloneVoice(mode = 'instant') {
  if (!STATE.cloneFile) {
    showToast('Upload an audio file or record from microphone first.', 'error');
    return;
  }
  const name = document.getElementById('clone_name').value.trim();
  if (!name) {
    showToast('Enter a name for your cloned voice.', 'error');
    return;
  }

  const btn = document.getElementById('btn_clone_submit');
  btn.disabled = true;
  btn.textContent = 'Analyzing & Cloning Voice...';

  try {
    const fd = new FormData();
    fd.append('sample', STATE.cloneFile);
    fd.append('name', name);
    fd.append('language', document.getElementById('clone_lang').value);
    fd.append('durationSec', document.getElementById('clone_duration').value || '25');
    fd.append('description', document.getElementById('clone_desc').value.trim());
    fd.append('mode', mode);

    const res = await fetch('/api/voices/clone', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Cloning failed');

    STATE.voices.unshift(data.voice);
    STATE.selectedVoiceId = data.voice.id;
    populateVoiceSelects();
    updateHomeStats();

    const box = document.getElementById('clone_result_box');
    const a = data.voice.analysis || {};
    const hasColab = Boolean((STATE.settings.colabUrl || '').trim());
    const colabHint = hasColab
      ? '<div style="margin-top:6px; color:#86efac; font-size:12px;">✓ Colab Neural GPU connected — exact sample cloning active!</div>'
      : '<div style="margin-top:8px; color:#fcd34d; font-size:11.5px; line-height:1.4;">Note: Built-in Local mode matches pitch &amp; warmth onto a preset voice (it cannot copy exact human vocal identity). For 1:1 human voice cloning of your sample, connect the free <strong>Pro Neural Clone (Colab T4)</strong>.</div>';
    box.innerHTML = `
      <div><strong>✓ Cloned "${escapeHtml(data.voice.name)}"</strong></div>
      <div style="margin-top:4px; color:#b4bdcc;">Detected Register: ${escapeHtml(data.voice.gender)} · Median Pitch: <strong>${a.medianF0 || '-'} Hz</strong> · Tone: ${escapeHtml(a.warmth || '-')} · Pace: ${escapeHtml(a.pace || '-')}</div>
      ${colabHint}
      <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">
        <button class="btn-generate" onclick="useClonedInPlayground('${data.voice.id}')">Use Voice in Text-to-Speech</button>
        ${hasColab ? '' : '<button class="btn-outline-sm" onclick="switchView(\'pro-clone\')">Connect Free Colab Clone</button>'}
      </div>
    `;
    box.classList.remove('hidden');
    showToast(`Voice "${data.voice.name}" cloned & ready!`);
  } catch (err) {
    showToast(err.message || 'Voice cloning error', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analyze & Clone Voice';
  }
}

function useClonedInPlayground(id) {
  STATE.selectedVoiceId = id;
  document.getElementById('voice_select').value = id;
  const v = STATE.voices.find((x) => x.id === id);
  if (v && v.isCloned && (STATE.settings.colabUrl || '').trim()) {
    document.getElementById('model_id').value = 'colab-neural';
  }
  onVoiceSelected();
  switchView('tts');
}

// Voice Library
function renderVoiceLibrary() {
  const q = (document.getElementById('library_search')?.value || '').toLowerCase();
  const grid = document.getElementById('voice_library_grid');
  const filtered = STATE.voices.filter((v) =>
    !q || v.name.toLowerCase().includes(q) || v.language.toLowerCase().includes(q) || (v.description || '').toLowerCase().includes(q)
  );

  grid.innerHTML = filtered.map((v) => {
    const bars = (v.analysis?.waveform || [25, 50, 75, 45, 85, 60, 40, 70, 90, 55, 35, 65, 80, 50, 30, 60])
      .slice(0, 24)
      .map((h) => `<span style="height:${Math.max(15, h)}%"></span>`).join('');
    return `
      <div class="voice-card ${v.id === STATE.selectedVoiceId ? 'selected' : ''}">
        <div class="voice-card-top">
          <div>
            <div class="voice-card-title">${escapeHtml(v.name)}</div>
            <div class="muted-text" style="margin:2px 0 0;">${escapeHtml(v.language)} · ${escapeHtml(v.gender)}</div>
          </div>
          <span class="voice-tag ${v.isCloned ? 'cloned' : ''}">${escapeHtml(v.isCloned ? 'Cloned' : v.category)}</span>
        </div>
        <div class="muted-text" style="margin:0;">${escapeHtml(v.description)}</div>
        <div class="waveform-bars">${bars}</div>
        ${v.sampleUrl ? `<audio controls src="${v.sampleUrl}" style="width:100%; height:28px;"></audio>` : ''}
        <div class="voice-card-actions">
          <button class="btn-generate" style="flex:1;" onclick="useClonedInPlayground('${v.id}')">Use Voice</button>
          ${v.isCloned ? `<button class="btn-outline-sm" onclick="deleteClonedVoice('${v.id}')">Delete</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

async function deleteClonedVoice(id) {
  if (!confirm('Delete this cloned voice?')) return;
  await fetch(`/api/voices/${encodeURIComponent(id)}`, { method: 'DELETE' });
  STATE.voices = STATE.voices.filter((v) => v.id !== id);
  populateVoiceSelects();
  renderVoiceLibrary();
  updateHomeStats();
}

// Story Script Narrator
function renderStoryScenes() {
  const container = document.getElementById('story_scenes_list');
  const voiceOpts = (selId) => STATE.voices.map((v) =>
    `<option value="${v.id}" ${v.id === selId ? 'selected' : ''}>${escapeHtml(v.name)}</option>`
  ).join('');

  container.innerHTML = STATE.storyScenes.map((sc, i) => `
    <div class="scene-card">
      <div class="scene-head">
        <span class="scene-num">Scene ${i + 1}</span>
        <select class="select-dark-sm" onchange="STATE.storyScenes[${i}].voice_id=this.value">${voiceOpts(sc.voice_id)}</select>
        <select class="select-dark-sm" onchange="STATE.storyScenes[${i}].emotion=this.value">
          <option value="warm" ${sc.emotion==='warm'?'selected':''}>Warm</option>
          <option value="calm" ${sc.emotion==='calm'?'selected':''}>Calm</option>
          <option value="sad" ${sc.emotion==='sad'?'selected':''}>Sad</option>
          <option value="suspense" ${sc.emotion==='suspense'?'selected':''}>Suspense</option>
          <option value="excited" ${sc.emotion==='excited'?'selected':''}>Excited</option>
          <option value="neutral" ${sc.emotion==='neutral'?'selected':''}>Neutral</option>
        </select>
        <select class="select-dark-sm" onchange="STATE.storyScenes[${i}].speed=Number(this.value)">
          <option value="0.80" ${sc.speed==0.8?'selected':''}>0.80x Slow</option>
          <option value="0.90" ${sc.speed==0.9?'selected':''}>0.90x Relaxed</option>
          <option value="0.95" ${sc.speed==0.95?'selected':''}>0.95x Calm</option>
          <option value="1.0" ${sc.speed==1?'selected':''}>1.00x Normal</option>
          <option value="1.15" ${sc.speed==1.15?'selected':''}>1.15x Brisk</option>
        </select>
        <button class="btn-outline-sm" style="margin-left:auto;" onclick="removeStoryScene(${i})">Remove</button>
      </div>
      <textarea class="input-dark" rows="2" oninput="STATE.storyScenes[${i}].text=this.value" placeholder="Enter narration or dialogue...">${escapeHtml(sc.text)}</textarea>
    </div>
  `).join('');
}

function addStoryScene() {
  STATE.storyScenes.push({
    voice_id: STATE.selectedVoiceId || STATE.voices[0]?.id || '',
    speed: 0.95,
    emotion: 'warm',
    text: '',
  });
  renderStoryScenes();
}

function removeStoryScene(idx) {
  if (STATE.storyScenes.length <= 1) return;
  STATE.storyScenes.splice(idx, 1);
  renderStoryScenes();
}

function autoSplitStory() {
  const raw = document.getElementById('story_bulk_paste').value.trim();
  if (!raw) {
    showToast('Paste your story text first.', 'error');
    return;
  }
  const paras = raw.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
  const vid = STATE.selectedVoiceId || STATE.voices[0]?.id || '';
  STATE.storyScenes = paras.map((p) => ({
    voice_id: vid,
    speed: 0.95,
    emotion: 'warm',
    text: p,
  }));
  renderStoryScenes();
  showToast(`Split story into ${paras.length} scenes!`);
}

async function generateFullStory() {
  const btn = document.getElementById('btn_story_generate');
  btn.disabled = true;
  btn.textContent = 'Generating Story...';

  try {
    const res = await fetch('/api/story/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('story_title').value.trim() || 'My Story',
        scenes: STATE.storyScenes,
        model_id: document.getElementById('model_id').value,
        language: document.getElementById('tts_language').value,
        sample_rate: Number(document.getElementById('sample_rate').value),
        pause_ms: Number(document.getElementById('story_pause_ms').value || 700),
        output_format: document.getElementById('story_format').value,
        pronunciation_dict_id: document.getElementById('pronunciation_dict_id').value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Story export failed');

    const card = document.getElementById('story_result_card');
    const audio = document.getElementById('story_audio_player');
    const dl = document.getElementById('story_download_btn');
    const mergedSrc = data.mergedDataUrl || data.mergedUrl;
    audio.src = mergedSrc;
    dl.href = mergedSrc;
    dl.download = data.mergedFilename;
    document.getElementById('story_meta_text').textContent = `${data.scenes.length} scenes merged · ${data.totalDurationSec}s total`;
    card.classList.remove('hidden');
    audio.play().catch(() => {});
    await loadHistory();
    showToast('Complete story narration generated!');
  } catch (err) {
    showToast(err.message || 'Story generation failed', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate & Merge Story';
  }
}

// Pronunciation Dictionaries
function addDictRuleRow(from = '', to = '') {
  const box = document.getElementById('dict_rules_container');
  const row = document.createElement('div');
  row.className = 'dict-rule-row';
  row.innerHTML = `
    <input type="text" class="input-dark dict-from" placeholder="Written (e.g. AI)" value="${escapeHtml(from)}" />
    <input type="text" class="input-dark dict-to" placeholder="Spoken (e.g. ए आई)" value="${escapeHtml(to)}" />
    <button class="btn-outline-sm" onclick="this.parentElement.remove()">✕</button>
  `;
  box.appendChild(row);
}

function renderPronunciationList() {
  const sel = document.getElementById('pronunciation_dict_id');
  const prev = sel.value;
  sel.innerHTML = '<option value="">None (Standard)</option>' +
    STATE.dicts.map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('');
  if (prev) sel.value = prev;

  const list = document.getElementById('dict_list');
  if (!list) return;
  list.innerHTML = STATE.dicts.map((d) => `
    <div style="padding:10px 0; border-bottom:1px solid var(--border-soft); display:flex; justify-content:space-between; align-items:center;">
      <div>
        <div style="font-weight:600;">${escapeHtml(d.name)}</div>
        <div class="muted-text" style="margin:2px 0 0;">${(d.rules || []).map((r) => `${escapeHtml(r.from)} → ${escapeHtml(r.to)}`).join(' · ')}</div>
      </div>
      <button class="btn-outline-sm" onclick="deleteDict('${d.id}')">Delete</button>
    </div>
  `).join('') || '<div class="muted-text">No dictionaries yet.</div>';
}

async function savePronunciationDict() {
  const name = document.getElementById('dict_name').value.trim();
  const rules = Array.from(document.querySelectorAll('.dict-rule-row')).map((r) => ({
    from: r.querySelector('.dict-from').value.trim(),
    to: r.querySelector('.dict-to').value.trim(),
  })).filter((r) => r.from && r.to);

  if (!name || !rules.length) {
    showToast('Enter a dictionary name and at least one replacement rule.', 'error');
    return;
  }

  const res = await fetch('/api/pronunciations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, rules }),
  });
  const data = await res.json();
  if (data.ok) {
    STATE.dicts.unshift(data.dictionary);
    document.getElementById('dict_name').value = '';
    document.getElementById('dict_rules_container').innerHTML = '';
    addDictRuleRow();
    renderPronunciationList();
    showToast('Pronunciation dictionary saved!');
  }
}

async function deleteDict(id) {
  await fetch(`/api/pronunciations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  STATE.dicts = STATE.dicts.filter((d) => d.id !== id);
  renderPronunciationList();
}

// Settings & Colab GPU Bridge
async function saveColabSettings() {
  const colabUrl = document.getElementById('pro_colab_url').value.trim();
  document.getElementById('set_colab_url').value = colabUrl;
  await saveEngineSettings();
}

async function saveEngineSettings() {
  const payload = {
    geminiApiKey: document.getElementById('set_gemini_key').value.trim(),
    colabUrl: document.getElementById('set_colab_url').value.trim(),
    exaggeration: Number(document.getElementById('set_exaggeration').value || 0.28),
    cfgWeight: Number(document.getElementById('set_cfg').value || 0.38),
    temperature: Number(document.getElementById('set_temp').value || 0.35),
    autoStoryPauses: document.getElementById('set_story_pauses').checked,
  };
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (data.ok) {
    STATE.settings = data.settings;
    document.getElementById('pro_colab_url').value = data.settings.colabUrl || '';
    if ((data.settings.colabUrl || '').trim()) {
      document.getElementById('model_id').value = 'colab-neural';
    }
    showToast('Settings saved!');
  }
}

async function testColabConnection(inputId = 'pro_colab_url') {
  const url = document.getElementById(inputId).value.trim();
  const msgEl = document.getElementById('colab_status_msg');
  if (msgEl) msgEl.textContent = 'Pinging Colab worker...';

  const res = await fetch('/api/settings/test-colab', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ colabUrl: url }),
  });
  const data = await res.json();
  if (data.ok) {
    if (msgEl) msgEl.textContent = `✓ Connected to Colab GPU (${data.health?.device || 'cuda'})`;
    showToast('Colab Neural Server connected!');
  } else {
    if (msgEl) msgEl.textContent = `✕ ${data.error}`;
    showToast(data.error, 'error');
  }
}

function openApiModal() {
  const vId = document.getElementById('voice_select').value;
  const body = {
    transcript: document.getElementById('tts_transcript').value || 'Hello from Voice Over Studio!',
    voice_id: vId,
    model_id: document.getElementById('model_id').value,
    language: document.getElementById('tts_language').value,
    sample_rate: Number(document.getElementById('sample_rate').value),
    generation_config: {
      speed: Number(document.getElementById('cfg_speed').value),
      volume: Number(document.getElementById('cfg_volume').value),
      emotion: document.getElementById('cfg_emotion').value,
    },
  };
  document.getElementById('api_snippet_code').textContent =
`curl -X POST http://localhost:3456/api/tts \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body, null, 2)}'`;
  document.getElementById('api_modal').classList.remove('hidden');
}

function closeApiModal() {
  document.getElementById('api_modal').classList.add('hidden');
}

function updateHomeStats() {
  const clonedCount = STATE.voices.filter((v) => v.isCloned).length;
  document.getElementById('home_cloned_count').textContent = clonedCount;
  document.getElementById('home_lib_count').textContent = STATE.voices.length - clonedCount;
  document.getElementById('home_history_count').textContent = STATE.history.length;
}

async function loadHistory() {
  const res = await fetch('/api/history');
  const data = await res.json();
  STATE.history = data.history || [];
  renderHistory();
}

async function initApp() {
  const params = new URLSearchParams(window.location.search);
  const qVoiceId = params.get('voice_id');
  if (qVoiceId) STATE.selectedVoiceId = qVoiceId;

  setupCloneDropZone();
  addDictRuleRow();
  updateSliderReadouts();

  const [vRes, dRes, hRes, sRes] = await Promise.all([
    fetch('/api/voices').then((r) => r.json()),
    fetch('/api/pronunciations').then((r) => r.json()),
    fetch('/api/history').then((r) => r.json()),
    fetch('/api/settings').then((r) => r.json()),
  ]);

  STATE.voices = vRes.voices || [];
  STATE.dicts = dRes.dictionaries || [];
  STATE.history = hRes.history || [];
  STATE.settings = sRes.settings || {};

  populateVoiceSelects();
  renderPronunciationList();
  renderHistory();
  updateHomeStats();

  document.getElementById('set_gemini_key').value = STATE.settings.geminiApiKey || '';
  document.getElementById('set_colab_url').value = STATE.settings.colabUrl || '';
  document.getElementById('pro_colab_url').value = STATE.settings.colabUrl || '';
  if ((STATE.settings.colabUrl || '').trim()) {
    const selV = STATE.voices.find((x) => x.id === STATE.selectedVoiceId);
    if (selV && selV.isCloned) {
      document.getElementById('model_id').value = 'colab-neural';
    }
  }
  document.getElementById('set_exaggeration').value = STATE.settings.exaggeration ?? 0.28;
  document.getElementById('set_cfg').value = STATE.settings.cfgWeight ?? 0.38;
  document.getElementById('set_temp').value = STATE.settings.temperature ?? 0.35;
  document.getElementById('set_story_pauses').checked = STATE.settings.autoStoryPauses !== false;

  document.getElementById('tts_transcript').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleGenerate();
    }
  });
}

document.addEventListener('DOMContentLoaded', initApp);
