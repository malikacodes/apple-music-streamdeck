// The two dials that play through my queue: Play Collection, which
// browses my playlists, albums or artists and plays the one it's on,
// and Queue, which shows what's coming up and jumps to a song.
//
// Both are built on MusicAction, and MusicAction lives in index.js,
// the one file that's allowed to import Stream Deck. So instead of
// importing it, this file is one function that gets MusicAction handed
// in and gives the two finished dials back. The helpers they share
// with the keys come in the same way:
//   play       plays a source through the queue, with a notice if it's empty
//   artFor     a tile's art by key, fetched in the background
//   sourceArt  the same for a playlist, album or artist
//   listMs     how long a list sits before a push reads it again
//   log        writes a line to the plugin's log
import { drawCollection, drawQueue, drawStripNotice } from "./draw.js";
import * as music from "./music.js";
import * as queue from "./queue.js";

export function queueDials(MusicAction, { play, artFor, sourceArt, listMs, log }) {
  class Collection extends MusicAction {
    strip = true;
    lists = new Map();
    picks = new Map();
    readAt = new Map();

    async onWillAppear(ev) {
      await super.onWillAppear(ev);
      await this.load(ev.action);
    }

    async onDidReceiveSettings(ev) {
      this.settings.set(ev.action.id, ev.payload.settings ?? {});
      await this.load(ev.action);
    }

    browse(target) {
      const browse = this.settings.get(target.id)?.browse;
      return ["albums", "artists"].includes(browse) ? browse : "playlists";
    }

    async load(target) {
      try {
        const browse = this.browse(target);
        const list = browse === "albums" ? await music.albums() : browse === "artists" ? await music.artists() : await music.playlists();
        this.lists.set(target.id, list);
        this.readAt.set(target.id, Date.now());
      } catch (err) {
        log(`Couldn't read my ${this.browse(target)}: ${err.message}`);
      }
      await this.render(target);
    }

    // The highlighted item, remembered by what it is, not by its place,
    // so a refreshed list doesn't move the highlight.
    at(target) {
      const list = this.lists.get(target.id) ?? [];
      const picked = this.picks.get(target.id);
      return Math.max(0, list.findIndex((item) => queue.sourceKey(item) === picked));
    }

    // Until the list has been read once, the strip only says what it's
    // going to show. "No playlists" there would be a fib for a second.
    draw(status, settings, target) {
      if (!this.lists.has(target.id)) return drawStripNotice(`My ${this.browse(target)}`, { dim: true });
      const list = this.lists.get(target.id);
      const at = this.at(target);
      // Only the three tiles on the strip ask for art.
      const items = list.map((item, i) => {
        const near = list.length <= 3 || [0, 1, list.length - 1].includes((i - at + list.length) % list.length);
        return { name: item.name, art: near ? sourceArt(item) : null };
      });
      return drawCollection({ items, at, empty: `No ${this.browse(target)}` });
    }

    turn(target, ticks) {
      const list = this.lists.get(target.id) ?? [];
      if (list.length === 0) return true;
      const next = (((this.at(target) + ticks) % list.length) + list.length) % list.length;
      this.picks.set(target.id, queue.sourceKey(list[next]));
      return this.render(target).then(() => true);
    }

    async press(target) {
      if (Date.now() - (this.readAt.get(target.id) ?? 0) > listMs) await this.load(target);
      const list = this.lists.get(target.id) ?? [];
      if (list.length === 0) return this.notice(target, `No ${this.browse(target)}`);
      return play(this, target, list[this.at(target)]);
    }
  }

  class Queue extends MusicAction {
    strip = true;
    picks = new Map();

    async onWillAppear(ev) {
      await super.onWillAppear(ev);
      await queue.refresh().catch((err) => log(`Couldn't read the queue playlist: ${err.message}`));
      await this.render(ev.action);
    }

    // Before Music has answered once, "Play from a dial" might not be
    // true yet, so the strip only says what it is.
    draw(status, settings, target) {
      if (status.running === undefined) return drawStripNotice("Queue", { dim: true });
      const view = queue.queueView(status, queue.current(), this.picks.get(target.id));
      const art = view.track ? artFor(view.track.id, () => music.queueArt(view.number, view.track.id)) : null;
      return drawQueue({ view, art, now: status });
    }

    turn(target, ticks, status) {
      const picked = queue.turnPick(status, queue.current(), this.picks.get(target.id), ticks);
      if (picked) this.picks.set(target.id, picked);
      return this.render(target).then(() => true);
    }

    // Plays the highlighted song. The highlight then falls back to "up
    // next", since the song it was on is now the one playing.
    async press(target, status) {
      const view = queue.queueView(status, queue.current(), this.picks.get(target.id));
      if (!view.live) return this.notice(target, "Play from a dial first");
      if (!view.track) return true;
      this.picks.delete(target.id);
      return queue.jump(view.number);
    }
  }

  return { Collection, Queue };
}
