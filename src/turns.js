// What a dial's turn does to the sound: the volume, my own mute, and
// scrubbing through the song, plus the rule that keeps a fast spin from
// drawing more pictures than the deck will take.
//
// Nothing in here knows about Stream Deck. index.js hands in the three
// things this file needs from it (what Music said last, a way to guess
// ahead of the next read, and a way to redraw the dials that show the
// volume) and gets back the handful of functions its dials call.
import * as music from "./music.js";

// Settings arrive as text, or not at all on a dial I've never opened
// the settings of. A step that isn't one of the menu's choices is 3,
// the same as my Audio Dial, so the two dials turn alike.
export function stepOf(settings) {
  const step = Number(settings.step);
  return [1, 2, 3, 5, 10].includes(step) ? step : 3;
}

// What the Multimedia dial's turn does, from its dropdown: the volume
// unless the settings say skip songs or scrub through the song.
export function turnsOf(settings) {
  return ["track", "seek"].includes(settings?.turns) ? settings.turns : "volume";
}

const MUTE_MS = 2000;
const TRUST_MS = 1500;
const DRAW_MS = 100;
const SEEK_S = 5;

// status() answers with what Music said last (or null before the first
// read), guess(change) writes over part of it until the next read, and
// redrawVolume() redraws every dial that shows the volume.
//
// All the "is a turn going on" bookkeeping lives inside this one call,
// so the volume and the scrubbing share it and nothing else can reach
// in and change it.
export function makeTurns({ status, guess, redrawVolume }) {
  // Music won't let a script set its own mute, so muting is mine: the
  // volume goes to 0 and the level it was at is kept here, and the next
  // push puts it back. If the volume moves away from 0 some other way
  // (Music's own slider), it isn't muted any more. A read that was already
  // on its way when I pushed still says the old volume, so the first two
  // seconds after a mute don't count.
  let mutedFrom = null;
  let mutedAt = 0;
  function isMuted() {
    const now = status();
    const settled = Date.now() - mutedAt > MUTE_MS && !sendingVolume;
    if (mutedFrom !== null && settled && now?.running && now.volume > 0) mutedFrom = null;
    return mutedFrom !== null || Boolean(now?.muted);
  }

  // Turning fast sends lots of small turns, each a few hundred
  // milliseconds of AppleScript. So the number on the strip moves on every
  // turn, but only one volume script runs at a time, and when it's done
  // it sends whatever the number is by then. Nothing piles up, and the
  // last turn always wins. A turn while muted starts from the level it
  // was muted at, like the volume keys on my keyboard.
  let wantedVolume = null;
  let sendingVolume = false;
  async function sendVolume(level, turned) {
    wantedVolume = Math.max(0, Math.min(100, level));
    lastTurnSend = Date.now();
    guess({ volume: wantedVolume });
    if (turned) drawTurned(turned);
    else await redrawVolume();
    if (sendingVolume) return true;
    sendingVolume = true;
    try {
      let sent;
      do {
        sent = wantedVolume;
        if (!(await music.setVolume(sent))) return false;
        lastTurnSend = Date.now();
      } while (wantedVolume !== sent);
      // The spin is over, so every dial showing the volume catches up
      // once, the other one included.
      if (turned) await redrawVolume();
      return true;
    } finally {
      sendingVolume = false;
      wantedVolume = null;
    }
  }

  // A turn is in progress while a volume or seek script is running and
  // for a second and a half after the last one (the same TRUST_MS my
  // Audio Dial uses). During that time the once a second read doesn't
  // ask Music anything, for two reasons:
  //   - Music's own volume lags a turn, so a read landing mid-turn put
  //     its older number back on the strip and the next click started
  //     from there.
  //   - Music answers one script at a time. A status read is about 380 ms,
  //     a volume change about 190, so a read that landed in the middle of
  //     a spin made every change behind it wait, and the sound caught up
  //     in lurches.
  // After the window the read is trusted again, which also puts a wrong
  // guess right.
  let lastTurnSend = 0;
  // If the Mac's clock is set back (a time zone change, a sync), "since"
  // goes negative, and without the >= 0 the read would be skipped until
  // the clock caught up again.
  function turning() {
    const since = Date.now() - lastTurnSend;
    return sendingVolume || sendingPosition || (since >= 0 && since < TRUST_MS);
  }

  // During a spin, only the dial I'm turning redraws, and at most once
  // every DRAW_MS. Stream Deck takes about ten pictures a second for the
  // whole plugin, and a fast spin is more clicks than that. Every click
  // used to redraw this strip and the Multimedia one (about 50 KB with
  // its album art), twenty pictures a second, and the deck froze the
  // strips while it caught up. The sound isn't held back: every click
  // still goes into wantedVolume and gets sent.
  //
  // The first click draws straight away so the dial feels instant. A
  // click inside the window asks for one more picture at its end (one
  // setTimeout, a single shot, not a repeating timer), which draws
  // whatever the number is by then, so the last picture is always the
  // last number. The other dial catches up once when the spin's sends
  // are done (see sendVolume).
  //
  // "turned" is the dial being turned: its kind (which knows how to
  // render) and the dial itself.
  let turnDrawnAt = 0;
  let turnDrawLater = null;
  let turnTarget = null;
  function drawTurned(turned) {
    turnTarget = turned;
    const wait = DRAW_MS - (Date.now() - turnDrawnAt);
    if (wait <= 0 && !turnDrawLater) {
      turnDrawnAt = Date.now();
      void turned.kind.render(turned.target);
      return;
    }
    turnDrawLater ??= setTimeout(() => {
      turnDrawLater = null;
      turnDrawnAt = Date.now();
      void turnTarget.kind.render(turnTarget.target);
    }, Math.max(0, wait));
  }

  function turnVolume(ticks, step, turned) {
    const now = status();
    if (!now?.running) return true;
    const from = wantedVolume ?? mutedFrom ?? now.volume;
    mutedFrom = null;
    return sendVolume(from + ticks * step, turned);
  }

  function toggleMute() {
    const now = status();
    if (!now?.running) return true;
    if (isMuted()) {
      const back = mutedFrom ?? 50;
      mutedFrom = null;
      return sendVolume(back);
    }
    mutedFrom = now.volume;
    mutedAt = Date.now();
    return sendVolume(0);
  }

  // Scrubbing on the Multimedia dial: five seconds a click, back or
  // forward, never past the end of the song. It's sent the way the volume
  // is (one script at a time, the last click wins, the strip redraws at
  // most every DRAW_MS), and the once a second read sits out the same
  // window after, or its older position would drag the bar back. That's
  // the second copy of sendVolume's loop; a third would be the time to
  // make them one.
  let wantedPosition = null;
  let sendingPosition = false;
  async function seekBy(ticks, turned) {
    const now = status();
    if (!now?.running || !now.id) return true;
    const from = wantedPosition ?? now.position;
    wantedPosition = Math.max(0, Math.min(Math.max(0, now.duration - 1), from + ticks * SEEK_S));
    lastTurnSend = Date.now();
    guess({ position: wantedPosition });
    drawTurned(turned);
    if (sendingPosition) return true;
    sendingPosition = true;
    try {
      let sent;
      do {
        sent = wantedPosition;
        if (!(await music.seek(sent))) return false;
        lastTurnSend = Date.now();
      } while (wantedPosition !== sent);
      return true;
    } finally {
      sendingPosition = false;
      wantedPosition = null;
    }
  }

  return { isMuted, turning, turnVolume, toggleMute, seekBy };
}
