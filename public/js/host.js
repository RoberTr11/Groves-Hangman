const socket = io();

const els = {
  roomCode: document.getElementById('roomCode'),
  playerList: document.getElementById('playerList'),
  statusText: document.getElementById('statusText'),
  categoryBox: document.getElementById('categoryBox'),
  categoryText: document.getElementById('categoryText'),
  wordDisplay: document.getElementById('wordDisplay'),
  wrongDisplay: document.getElementById('wrongDisplay'),
  roundOver: document.getElementById('roundOver'),
  roWord: document.getElementById('roWord'),
  roLog: document.getElementById('roLog'),
  skipBtn: document.getElementById('skipBtn'),
  nextBtn: document.getElementById('nextBtn'),
  toast: document.getElementById('toast'),
  toastMsg: document.getElementById('toastMsg')
};

let state = { lobby: {}, status: 'lobby', wrongGuesses: 0 };

function escapeHtml(text) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return String(text == null ? '' : text).replace(/[&<>"']/g, ch => map[ch]);
}

function toastShow(msg) {
  els.toastMsg.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastShow.timer);
  toastShow.timer = setTimeout(() => els.toast.classList.add('hidden'), 3500);
}

socket.on('connect', () => socket.emit('hostJoin'));
socket.on('hostReady', ({ roomCode }) => { els.roomCode.textContent = roomCode; });
socket.on('error', ({ message }) => toastShow(message));
socket.on('disconnect', () => toastShow('Disconnected from server'));
socket.on('reconnect', () => socket.emit('hostJoin'));

socket.on('lobbyState', data => {
  state.lobby = data;
  render();
});

socket.on('syncState', data => {
  state = { ...state, ...data };
  render();
});

socket.on('wordSubmitted', data => {
  state.status = 'playing';
  state.masked = data.masked;
  state.category = data.category;
  state.wrongGuesses = data.wrongGuesses;
  state.guessedLetters = [];
  state.roundOver = null;
  render();
  toastShow(`Word submitted by ${escapeHtml(data.chooser)}! Guesses start.`);
});

socket.on('turnState', data => {
  state.status = data.status;
  state.masked = data.masked;
  state.category = data.category;
  state.guessedLetters = data.guessedLetters;
  state.wrongGuesses = data.wrongGuesses;
  state.activeGuesserId = data.activeGuesserId;
  state.activeGuesserName = data.activeGuesserName;
  state.chooserName = data.chooserName;
  state.roundOver = null;
  render();
});

socket.on('letterResult', data => {
  state.masked = data.masked;
  state.wrongGuesses = data.wrongGuesses;
  render();
  if (data.solved) {
    toastShow(`${escapeHtml(data.player)} solved the word! +25 bonus`);
  } else if (data.wrong) {
    toastShow(`${data.letter} is not in the word.`);
  } else {
    toastShow(`${escapeHtml(data.player)} guessed ${data.letter} (+${data.points})`);
  }
});

socket.on('roundOver', data => {
  state.status = 'roundover';
  state.roundOver = data;
  render();
  toastShow('Round Over!');
});

socket.on('roundReset', () => {
  state.roundOver = null;
  state.status = 'choosing';
  render();
});

function render() {
  const lobby = state.lobby || {};
  if (lobby.roomCode) els.roomCode.textContent = lobby.roomCode;

  // Players list
  const chooserId = lobby.chooser ? lobby.chooser.id : null;
  let rows = '';
  const players = lobby.players || [];
  players.forEach((p, i) => {
    const isChooser = p.id === chooserId;
    rows += `
      <div class="player-row${isChooser ? ' chooser' : ''}">
        <span class="seat">#${i + 1}</span>
        <span class="name">${escapeHtml(p.name)}${isChooser ? ' 👑' : ''}</span>
        <span class="score">${p.score}</span>
        <button class="kick" data-id="${escapeHtml(p.id)}">Kick</button>
      </div>
    `;
  });
  els.playerList.innerHTML = rows || '<div style="color:#666;text-align:center;padding:12px;">Waiting for players to join on their phones...</div>';

  // Status text
  let txt = 'Waiting for players...';
  if (lobby.status === 'choosing') {
    txt = `Waiting for ${escapeHtml(state.chooserName || lobby.chooser?.name || 'Chooser')} to pick a secret word...`;
  } else if (lobby.status === 'playing') {
    txt = `Turn: ${escapeHtml(state.activeGuesserName || 'Guesser')}`;
  } else if (lobby.status === 'roundover') {
    txt = 'Round Over!';
  }
  els.statusText.textContent = txt;

  // Category
  if (state.category) {
    els.categoryText.textContent = state.category;
    els.categoryBox.classList.remove('hidden');
  } else {
    els.categoryBox.classList.add('hidden');
  }

  // Word display
  const masked = state.masked || [];
  els.wordDisplay.innerHTML = masked.map(ch => {
    if (ch === ' ') return '<span class="letter blank">&nbsp;</span>';
    if (ch === '_') return '<span class="letter blank">_</span>';
    return `<span class="letter revealed">${escapeHtml(ch)}</span>`;
  }).join('');

  // Gallows parts
  const wrongs = state.wrongGuesses || 0;
  for (let i = 1; i <= 6; i++) {
    const p = document.getElementById(`p${i}`);
    if (p) p.classList.toggle('drawn', i <= wrongs);
  }
  els.wrongDisplay.textContent = `Wrong Guesses: ${wrongs}/6`;

  // Round over panel
  if (lobby.status === 'roundover' && state.roundOver) {
    els.roundOver.classList.remove('hidden');
    els.roWord.textContent = state.roundOver.word;
    const names = {};
    (state.roundOver.players || []).forEach(p => { names[p.id] = p.name; });
    let logHtml = '';
    (state.roundOver.log || []).forEach(e => {
      if (e.type === 'reveal') logHtml += `<div>✔ ${escapeHtml(names[e.playerId] || 'Player')} guessed ${e.letter} (+${e.points})</div>`;
      else if (e.type === 'solve') logHtml += `<div>🌟 ${escapeHtml(names[e.playerId] || 'Player')} solved the word! (+25)</div>`;
      else if (e.type === 'chooserBonus') logHtml += `<div>🛡️ Chooser ${escapeHtml(names[e.playerId] || 'Player')} gained +50 (gallows reached 6)</div>`;
    });
    els.roLog.innerHTML = logHtml || '<div>Round ended.</div>';
    els.nextBtn.classList.remove('hidden');
  } else {
    els.roundOver.classList.add('hidden');
    els.nextBtn.classList.add('hidden');
  }
}

els.skipBtn.addEventListener('click', () => socket.emit('skipTurn'));
els.nextBtn.addEventListener('click', () => socket.emit('nextRound'));
els.playerList.addEventListener('click', e => {
  const btn = e.target.closest('.kick');
  if (!btn) return;
  const id = btn.getAttribute('data-id');
  if (id) socket.emit('kickPlayer', { id });
});
