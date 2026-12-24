const socket = io();
const STORAGE_KEY = 'gh:session';

const session = { roomCode: null, playerId: null, name: null };
let currentState = null;
let lastGuessTime = 0;

const views = {
  join: document.getElementById('joinView'),
  waiting: document.getElementById('waitingView'),
  chooser: document.getElementById('chooserView'),
  guessing: document.getElementById('guessingView'),
  submitted: document.getElementById('submittedView'),
  roundOver: document.getElementById('roundOverView'),
  kicked: document.getElementById('kickedView')
};

function showView(name) {
  Object.values(views).forEach(v => v.classList.add('hidden'));
  if (views[name]) views[name].classList.remove('hidden');
}

// Load session
const raw = sessionStorage.getItem(STORAGE_KEY);
if (raw) {
  try { Object.assign(session, JSON.parse(raw)); } catch {}
}

function saveSession() {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

function escapeHtml(text) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return String(text == null ? '' : text).replace(/[&<>"']/g, ch => map[ch]);
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  const toastMsg = document.getElementById('toastMsg');
  if (!toast || !toastMsg) return;
  toastMsg.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.add('hidden'), 3000);
}

// Join form wiring
const roomInput = document.getElementById('roomInput');
const nickInput = document.getElementById('nickInput');
const joinBtn = document.getElementById('joinBtn');

function validateJoin() {
  const code = roomInput.value.trim();
  const nick = nickInput.value.trim();
  joinBtn.disabled = code.length !== 4 || nick.length === 0;
}

roomInput.addEventListener('input', e => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
  validateJoin();
});
nickInput.addEventListener('input', validateJoin);

if (session.roomCode) roomInput.value = session.roomCode;
if (session.name) nickInput.value = session.name;
validateJoin();

if (session.roomCode && session.playerId) {
  showView('waiting');
  document.getElementById('waitingTitle').textContent = 'Reconnecting...';
  document.getElementById('waitingMsg').textContent = 'Rejoining your seat...';
  socket.emit('reconnectGame', { roomCode: session.roomCode, playerId: session.playerId });
} else {
  showView('join');
}

joinBtn.addEventListener('click', () => {
  session.roomCode = roomInput.value.trim().toUpperCase();
  session.name = nickInput.value.trim();
  saveSession();
  socket.emit('joinGame', { name: session.name, roomCode: session.roomCode, playerId: null });
  showView('waiting');
  document.getElementById('waitingTitle').textContent = 'Joining...';
  document.getElementById('waitingMsg').textContent = 'Joining room...';
});

socket.on('joined', data => {
  session.playerId = data.playerId;
  session.name = data.name;
  saveSession();
  applyState(data);
});

socket.on('reconnected', data => {
  session.playerId = data.playerId;
  session.name = data.name;
  saveSession();
  applyState(data);
});

socket.on('error', data => {
  const msg = data && data.message ? data.message : String(data);
  showToast(msg);
  if (!session.playerId) showView('join');
});

socket.on('wordSubmitted', data => {
  if (currentState) {
    currentState.status = 'playing';
    currentState.masked = data.masked;
    currentState.category = data.category;
    currentState.wrongGuesses = data.wrongGuesses;
    currentState.guessedLetters = [];
    applyState(currentState);
  }
});

socket.on('turnState', data => {
  currentState = { ...(currentState || {}), ...data };
  applyState(currentState);
});

socket.on('letterResult', data => {
  if (currentState) {
    currentState.masked = data.masked;
    currentState.wrongGuesses = data.wrongGuesses;
    currentState.guessedLetters = Array.from(new Set([...(currentState.guessedLetters || []), data.letter]));
    applyState(currentState);
  }
  if (data.solved) showToast(`${escapeHtml(data.player)} solved the word!`);
  else if (data.wrong) showToast(`${data.letter} was not in the word.`);
  else showToast(`${escapeHtml(data.player)} guessed ${data.letter}`);
});

socket.on('roundOver', data => {
  if (currentState) {
    currentState.status = 'roundover';
    currentState.roundOver = data;
    applyState(currentState);
  }
});

socket.on('roundReset', () => {
  if (currentState) {
    currentState.status = 'choosing';
    currentState.roundOver = null;
    applyState(currentState);
  }
});

socket.on('playerKicked', () => {
  session.roomCode = null;
  session.playerId = null;
  session.name = null;
  sessionStorage.removeItem(STORAGE_KEY);
  showView('kicked');
});

socket.on('disconnect', () => showToast('Disconnected from server...'));
socket.on('reconnect', () => {
  if (session.playerId && session.roomCode) {
    socket.emit('reconnectGame', { roomCode: session.roomCode, playerId: session.playerId });
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (socket.disconnected && session.playerId && session.roomCode) {
      socket.connect();
      socket.emit('reconnectGame', { roomCode: session.roomCode, playerId: session.playerId });
    }
  }
});

function applyState(s) {
  currentState = s;
  const me = session.playerId;
  const isChooser = Boolean(s.chooserId && s.chooserId === me);
  const isGuesser = Boolean(s.activeGuesserId && s.activeGuesserId === me);

  if (s.status === 'roundover') {
    showView('roundOver');
    const r = s.roundOver || {};
    document.getElementById('roWord').textContent = r.word || '';
    document.getElementById('roMsg').textContent = r.solved ? 'The word was solved!' : 'Gallows reached 6 wrong guesses.';
    return;
  }

  if (s.status === 'playing') {
    if (isChooser) {
      showView('submitted');
    } else if (isGuesser) {
      showView('guessing');
      document.getElementById('guessTitle').textContent = 'Your Turn to Guess!';
      document.getElementById('guessMsg').textContent = 'Tap a letter below:';
      renderKeyboard(s.guessedLetters || [], true);
      const wordEl = document.getElementById('guessWord');
      wordEl.innerHTML = (s.masked || []).map(ch => `<span class="letter${ch === ' ' ? ' blank' : ''}">${ch === ' ' ? ' ' : escapeHtml(ch)}</span>`).join('');
    } else {
      showView('waiting');
      document.getElementById('waitingTitle').textContent = 'Round in Progress';
      document.getElementById('waitingMsg').textContent = `Waiting for ${escapeHtml(s.activeGuesserName || 'guesser')}...`;
    }
    return;
  }

  if (s.status === 'choosing') {
    if (isChooser) {
      showView('chooser');
    } else {
      showView('waiting');
      document.getElementById('waitingTitle').textContent = 'Picking Secret Word';
      document.getElementById('waitingMsg').textContent = `Waiting for ${escapeHtml(s.chooserName || 'Chooser')} to pick a secret word...`;
    }
    return;
  }

  // lobby / default
  showView('waiting');
  document.getElementById('waitingTitle').textContent = 'Lobby';
  document.getElementById('waitingMsg').textContent = 'Waiting for players to join...';
}

function renderKeyboard(guessed, enabled) {
  const container = document.getElementById('keyboard');
  container.innerHTML = '';
  for (let i = 0; i < 26; i++) {
    const letter = String.fromCharCode(65 + i);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'key' + (guessed.includes(letter) ? ' used' : '');
    btn.textContent = letter;
    btn.disabled = !enabled || guessed.includes(letter);
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const now = Date.now();
      if (now - lastGuessTime < 400) return;
      lastGuessTime = now;
      btn.disabled = true;
      socket.emit('guessLetter', { letter });
    });
    container.appendChild(btn);
  }
}

// Chooser word input
const wordInput = document.getElementById('wordInput');
const submitWordBtn = document.getElementById('submitWordBtn');
const wordError = document.getElementById('wordError');

wordInput.addEventListener('input', e => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z ]/g, '');
  const val = e.target.value.trim();
  const valid = val.length >= 2 && val.length <= 25 && /[A-Z]/.test(val);
  submitWordBtn.disabled = !valid;
  if (!valid && val.length > 0) {
    wordError.textContent = 'Use 2-25 letters (A-Z and spaces). At least one letter required.';
    wordError.style.display = 'block';
  } else {
    wordError.style.display = 'none';
  }
});

submitWordBtn.addEventListener('click', () => {
  const word = wordInput.value.trim().toUpperCase();
  const category = document.getElementById('hintInput').value.trim();
  if (word.length < 2) return;
  socket.emit('submitWord', { word, category });
});

document.getElementById('rejoinBtn').addEventListener('click', () => {
  session.roomCode = null;
  session.playerId = null;
  session.name = null;
  sessionStorage.removeItem(STORAGE_KEY);
  showView('join');
  validateJoin();
});
