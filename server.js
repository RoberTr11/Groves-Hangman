const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling']
});

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const MAX_WRONG = 6;
const WORD_MIN_LEN = 2;
const WORD_MAX_LEN = 25;

app.use(express.static(path.join(__dirname, 'public')));

const roomCode = (() => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let code = '';
  for (let i = 0; i < 4; i += 1) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
})();

console.log(`[Groves-Hangman] Room code generated: ${roomCode}`);

let hostSocketId = null;
const players = [];

const game = {
  status: 'lobby', // lobby | choosing | playing | roundover
  word: null,
  category: null,
  revealedLetters: new Set(),
  guessedLetters: new Set(),
  chooserIndex: null,
  guesserIndex: null,
  guessOrder: [],
  wrongGuesses: 0,
  roundLog: []
};

function sanitizeName(name) {
  return String(name || '').trim().replace(/[<>&"']/g, '').slice(0, 20);
}

function sanitizeCategory(category) {
  return String(category || '').trim().slice(0, 60);
}

function validateWord(word) {
  const w = String(word || '').trim().toUpperCase();
  if (w.length < WORD_MIN_LEN || w.length > WORD_MAX_LEN) return null;
  if (!/^[A-Z ]+$/.test(w)) return null;
  if (!/[A-Z]/.test(w)) return null;
  return w;
}

function getPlayerBySocketId(socketId) {
  return players.find(p => p.socketId === socketId);
}

function getPlayerById(playerId) {
  return players.find(p => p.id === playerId);
}

function chooserPlayer() {
  if (game.chooserIndex === null) return null;
  return players[game.chooserIndex] || null;
}

function guessOrderIndexes() {
  const order = [];
  for (let i = 0; i < players.length; i += 1) {
    if (game.chooserIndex === null || i !== game.chooserIndex) order.push(i);
  }
  return order;
}

function currentGuesser() {
  if (game.status !== 'playing') return null;
  const order = guessOrderIndexes();
  if (order.length === 0 || game.guesserIndex === null) return null;
  return players[order[game.guesserIndex % order.length]] || null;
}

function maskedWord() {
  if (!game.word) return [];
  return game.word.split('').map(ch => {
    if (ch === ' ') return ' ';
    if (game.revealedLetters.has(ch)) return ch;
    return '_';
  });
}

function isSolved() {
  if (!game.word) return false;
  for (const ch of game.word) {
    if (ch !== ' ' && !game.revealedLetters.has(ch)) return false;
  }
  return true;
}

function clearRound() {
  game.word = null;
  game.category = null;
  game.revealedLetters = new Set();
  game.guessedLetters = new Set();
  game.wrongGuesses = 0;
  game.guesserIndex = null;
  game.guessOrder = [];
  game.roundLog = [];
}

function startNextRound() {
  if (players.length === 0) {
    game.status = 'lobby';
    game.chooserIndex = null;
    clearRound();
  } else {
    game.chooserIndex = (game.chooserIndex === null ? 0 : (game.chooserIndex + 1)) % players.length;
    clearRound();
    game.status = 'choosing';
  }
  io.emit('roundReset');
  broadcastLobby();
  if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
}

function broadcastLobby() {
  io.emit('lobbyState', {
    roomCode,
    players: players.map(p => ({ id: p.id, name: p.name, score: p.score })),
    status: game.status,
    chooser: chooserPlayer() ? { id: chooserPlayer().id, name: chooserPlayer().name } : null,
    hostConnected: !!hostSocketId
  });
}

function hostState() {
  const guesser = currentGuesser();
  return {
    status: game.status,
    masked: maskedWord(),
    category: game.category,
    guessedLetters: Array.from(game.guessedLetters),
    wrongGuesses: game.wrongGuesses,
    maxWrong: MAX_WRONG,
    activeGuesserId: guesser ? guesser.id : null,
    activeGuesserName: guesser ? guesser.name : null,
    chooserName: chooserPlayer() ? chooserPlayer().name : null,
    players: players.map(p => ({ id: p.id, name: p.name, score: p.score })),
    roundOver: game.status === 'roundover' ? buildRoundOver() : null
  };
}

function playerState(playerId) {
  const player = getPlayerById(playerId);
  const c = chooserPlayer();
  const isChooser = Boolean(c && c.id === playerId);
  const guesser = currentGuesser();
  return {
    status: game.status,
    chooserId: c ? c.id : null,
    isChooser,
    isGuesser: Boolean(guesser && guesser.id === playerId),
    masked: maskedWord(),
    category: game.category,
    guessedLetters: Array.from(game.guessedLetters),
    wrongGuesses: game.wrongGuesses,
    maxWrong: MAX_WRONG,
    activeGuesserId: guesser ? guesser.id : null,
    activeGuesserName: guesser ? guesser.name : null,
    chooserName: chooserPlayer() ? chooserPlayer().name : null,
    players: players.map(p => ({ id: p.id, name: p.name, score: p.score })),
    roundOver: game.status === 'roundover' ? buildRoundOver() : null
  };
}

function buildRoundOver() {
  const c = chooserPlayer();
  return {
    word: game.word,
    category: game.category,
    wrongGuesses: game.wrongGuesses,
    maxWrong: MAX_WRONG,
    solved: isSolved(),
    log: game.roundLog.slice(),
    players: players.map(p => ({ id: p.id, name: p.name, score: p.score })),
    chooserId: c ? c.id : null
  };
}

function advanceGuesser() {
  const order = guessOrderIndexes();
  if (order.length === 0) return;
  game.guesserIndex = (game.guesserIndex === null ? 0 : (game.guesserIndex + 1)) % order.length;
}

function sendTurnState() {
  const guesser = currentGuesser();
  const c = chooserPlayer();
  const payload = {
    status: game.status,
    activeGuesserId: guesser ? guesser.id : null,
    activeGuesserName: guesser ? guesser.name : null,
    chooserId: c ? c.id : null,
    chooserName: c ? c.name : null,
    guessedLetters: Array.from(game.guessedLetters),
    wrongGuesses: game.wrongGuesses,
    maxWrong: MAX_WRONG,
    masked: maskedWord(),
    category: game.category
  };
  io.emit('turnState', payload);
  if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
}

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('hostJoin', () => {
    if (hostSocketId) {
      const existing = io.sockets.sockets.get(hostSocketId);
      if (existing) {
        socket.emit('error', { message: 'A host is already connected' });
        return;
      }
    }
    hostSocketId = socket.id;
    socket.join('host');
    socket.emit('hostReady', { roomCode });
    broadcastLobby();
    if (game.status !== 'lobby') {
      socket.emit('syncState', hostState());
    }
  });

  socket.on('joinGame', ({ name, roomCode: code, playerId }) => {
    const codeUpper = String(code || '').toUpperCase();
    if (codeUpper !== roomCode) {
      socket.emit('error', { message: 'Invalid room code' });
      return;
    }

    const existing = playerId ? getPlayerById(playerId) : null;
    if (existing) {
      existing.socketId = socket.id;
      socket.emit('reconnected', { ...playerState(existing.id), name: existing.name, score: existing.score, playerId: existing.id });
      broadcastLobby();
      if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
      return;
    }

    if (players.length >= MAX_PLAYERS) {
      socket.emit('error', { message: 'Room is full (10 players max)' });
      return;
    }

    const player = {
      id: crypto.randomUUID(),
      socketId: socket.id,
      name: sanitizeName(name) || 'Player',
      score: 0
    };
    players.push(player);

    if (game.status === 'lobby') {
      game.status = 'choosing';
      game.chooserIndex = 0;
    }

    socket.emit('joined', {
      playerId: player.id,
      name: player.name,
      roomCode,
      ...playerState(player.id)
    });

    broadcastLobby();
    if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
  });

  socket.on('reconnectGame', ({ roomCode: code, playerId }) => {
    const codeUpper = String(code || '').toUpperCase();
    if (codeUpper !== roomCode) {
      socket.emit('error', { message: 'Invalid room code' });
      return;
    }
    const player = playerId ? getPlayerById(playerId) : null;
    if (!player) {
      socket.emit('error', { message: 'Player session not found. Please rejoin.' });
      return;
    }
    player.socketId = socket.id;
    socket.emit('reconnected', { playerId: player.id, name: player.name, score: player.score, ...playerState(player.id) });
    broadcastLobby();
    if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
  });

  socket.on('submitWord', ({ word, category }) => {
    const player = getPlayerBySocketId(socket.id);
    if (!player) return;
    if (game.status !== 'choosing') {
      return socket.emit('error', { message: 'Words are not being accepted right now' });
    }
    const c = chooserPlayer();
    if (!c || c.id !== player.id) {
      return socket.emit('error', { message: 'Only the current word chooser can submit a secret word' });
    }
    const w = validateWord(word);
    if (!w) {
      return socket.emit('error', { message: 'Secret word must be 2-25 characters (A-Z and spaces only)' });
    }
    game.word = w;
    game.category = sanitizeCategory(category);
    game.status = 'playing';
    game.guessOrder = guessOrderIndexes();
    game.guesserIndex = 0;
    game.roundLog = [];

    io.emit('wordSubmitted', {
      masked: maskedWord(),
      category: game.category,
      wrongGuesses: 0,
      maxWrong: MAX_WRONG,
      chooser: player.name
    });
    if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
    sendTurnState();
  });

  socket.on('guessLetter', ({ letter } = {}) => {
    const player = getPlayerBySocketId(socket.id);
    if (!player) return;
    if (game.status !== 'playing') return socket.emit('error', { message: 'No round in progress' });

    const guesser = currentGuesser();
    if (!guesser || guesser.id !== player.id) {
      return socket.emit('error', { message: 'It is not your turn to guess.' });
    }
    if (chooserPlayer() && chooserPlayer().id === player.id) {
      return socket.emit('error', { message: 'The word chooser cannot guess letters.' });
    }

    const l = String(letter || '').trim().toUpperCase();
    if (!/^[A-Z]$/.test(l)) return socket.emit('error', { message: 'Invalid letter.' });
    if (game.guessedLetters.has(l)) {
      return socket.emit('error', { message: `${l} has already been guessed.` });
    }

    game.guessedLetters.add(l);
    const positions = [];
    game.word.split('').forEach((ch, i) => { if (ch === l) positions.push(i); });

    let solved = false;
    let wrong = false;
    let points = 0;

    if (positions.length > 0) {
      game.revealedLetters.add(l);
      points = positions.length * 10;
      player.score += points;
      game.roundLog.push({ type: 'reveal', playerId: player.id, letter: l, positions, points });
      solved = isSolved();
      if (solved) {
        player.score += 25;
        game.roundLog.push({ type: 'solve', playerId: player.id, bonus: 25 });
      }
    } else {
      wrong = true;
      game.wrongGuesses += 1;
      game.roundLog.push({ type: 'fail', playerId: player.id, letter: l });
    }

    io.emit('letterResult', {
      letter: l, player: player.name, positions, wrong, points, solved,
      wrongGuesses: game.wrongGuesses, masked: maskedWord()
    });

    if (solved || game.wrongGuesses >= MAX_WRONG) {
      if (chooserPlayer() && game.wrongGuesses >= MAX_WRONG && !solved) {
        const c = chooserPlayer();
        c.score += 50;
        game.roundLog.push({ type: 'chooserBonus', playerId: c.id, bonus: 50 });
      }
      game.status = 'roundover';
      io.emit('roundOver', buildRoundOver());
      if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
    } else {
      advanceGuesser();
      sendTurnState();
    }
  });

  socket.on('skipTurn', () => {
    if (socket.id !== hostSocketId) return;
    if (game.status === 'playing') {
      advanceGuesser();
      sendTurnState();
    } else if (game.status === 'choosing' || game.status === 'roundover') {
      startNextRound();
    }
  });

  socket.on('nextRound', () => {
    if (socket.id !== hostSocketId) return;
    if (game.status !== 'roundover' && game.status !== 'choosing') return;
    startNextRound();
  });

  socket.on('kickPlayer', ({ id: kickId } = {}) => {
    if (socket.id !== hostSocketId) return;
    const idx = players.findIndex(p => p.id === kickId);
    if (idx === -1) return;
    const kicked = players[idx];
    const kickedSocketId = kicked.socketId;
    players.splice(idx, 1);

    if (kickedSocketId) {
      const s = io.sockets.sockets.get(kickedSocketId);
      if (s) { s.emit('playerKicked'); s.disconnect(true); }
    }

    const wasChooser = game.chooserIndex !== null && idx === game.chooserIndex;

    if (players.length === 0) {
      game.status = 'lobby';
      game.chooserIndex = null;
      clearRound();
    } else {
      if (game.chooserIndex !== null) {
        if (idx < game.chooserIndex) game.chooserIndex -= 1;
        if (wasChooser) {
          game.chooserIndex = game.chooserIndex >= players.length ? 0 : game.chooserIndex;
        }
      }
      if (game.status === 'playing' || game.status === 'choosing') {
        if (wasChooser) {
          clearRound();
          game.status = 'choosing';
        } else if (game.status === 'playing') {
          const order = guessOrderIndexes();
          if (order.length === 0) {
            game.status = 'roundover';
            io.emit('roundOver', buildRoundOver());
          } else {
            if (game.guesserIndex === null || game.guesserIndex >= order.length) game.guesserIndex = 0;
            sendTurnState();
          }
        }
      }
    }

    broadcastLobby();
    if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    if (socket.id === hostSocketId) {
      hostSocketId = null;
      return;
    }
    const idx = players.findIndex(p => p.socketId === socket.id);
    if (idx === -1) return;
    const wasChooser = game.chooserIndex !== null && idx === game.chooserIndex;
    players.splice(idx, 1);

    if (players.length === 0) {
      game.status = 'lobby';
      game.chooserIndex = null;
      clearRound();
    } else {
      if (game.chooserIndex !== null) {
        if (idx < game.chooserIndex) game.chooserIndex -= 1;
        if (wasChooser) {
          game.chooserIndex = game.chooserIndex >= players.length ? 0 : game.chooserIndex;
        }
      }
      if (game.status === 'playing') {
        const order = guessOrderIndexes();
        if (order.length === 0) {
          game.status = 'roundover';
          io.emit('roundOver', buildRoundOver());
        } else if (game.guesserIndex === null || game.guesserIndex >= order.length) {
          game.guesserIndex = 0;
          sendTurnState();
        }
      }
      if (wasChooser && (game.status === 'choosing' || game.status === 'playing')) {
        clearRound();
        game.status = 'choosing';
      }
    }

    broadcastLobby();
    if (hostSocketId) io.to(hostSocketId).emit('syncState', hostState());
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Groves-Hangman] Server running on http://0.0.0.0:${PORT}`);
});
