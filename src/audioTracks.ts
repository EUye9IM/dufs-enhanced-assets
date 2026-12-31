export interface AudioTrackOption {
  id: string;
  label: string;
  language: string;
  codec: string;
  supported: boolean;
}

export interface AudioTracksInfo {
  options: AudioTrackOption[];
  selectedId: string;
  select: (id: string) => void;
}

export interface MediaAudioTrack {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly language: string;
  readonly codec: string;
  readonly supported: boolean;
  enabled: boolean;
}

class AudioTrack implements MediaAudioTrack {
  readonly kind = "main";
  #enabled = false;

  constructor(
    private readonly list: MediaAudioTrackList,
    readonly id: string,
    readonly label: string,
    readonly language: string,
    readonly codec: string,
    readonly supported: boolean,
  ) {}

  get enabled(): boolean {
    return this.#enabled;
  }

  set enabled(value: boolean) {
    this.list.handleEnabledChange(this, !!value);
  }

  setEnabledInternal(value: boolean): boolean {
    if (this.#enabled === value) return false;
    this.#enabled = value;
    return true;
  }
}

/**
 * Minimal `AudioTrackList` compatible with Video.js 10's audio-track feature:
 * it is iterable, has a length and exposes `EventTarget` events.
 */
export class MediaAudioTrackList extends EventTarget {
  #tracks: AudioTrack[] = [];
  #selectedId = "";
  #selectHandler: ((id: string) => void) | null = null;
  #changeQueued = false;

  get length(): number {
    return this.#tracks.length;
  }

  [Symbol.iterator](): Iterator<MediaAudioTrack> {
    return this.#tracks.values();
  }

  get selectedId(): string {
    return this.#selectedId;
  }

  isSupported(id: string): boolean {
    return this.#tracks.some((track) => track.id === id && track.supported);
  }

  setTracks(options: AudioTrackOption[], selectedId: string, select?: (id: string) => void): void {
    for (const old of this.#tracks) {
      this.dispatchEvent(new Event("removetrack"));
    }
    this.#tracks = options.map(
      (option) => new AudioTrack(this, option.id, option.label, option.language, option.codec, option.supported),
    );
    this.#selectHandler = select ?? null;
    const initial = this.#tracks.find((track) => track.id === selectedId && track.supported);
    if (initial) initial.setEnabledInternal(true);
    this.#selectedId = initial?.id ?? "";
    for (const track of this.#tracks) {
      this.dispatchEvent(new Event("addtrack"));
    }
    this.scheduleChange();
  }

  handleEnabledChange(track: AudioTrack, value: boolean): void {
    if (!this.#tracks.includes(track)) return;
    if (value) {
      if (!track.supported) return;
      let changed = false;
      for (const other of this.#tracks) {
        if (other !== track) changed = other.setEnabledInternal(false) || changed;
      }
      changed = track.setEnabledInternal(true) || changed;
      if (!changed) return;
      this.#selectedId = track.id;
      this.scheduleChange();
      this.#selectHandler?.(track.id);
      return;
    }
    const changed = track.setEnabledInternal(false);
    if (this.#selectedId === track.id) this.#selectedId = "";
    if (changed) this.scheduleChange();
  }

  private scheduleChange(): void {
    if (this.#changeQueued) return;
    this.#changeQueued = true;
    queueMicrotask(() => {
      this.#changeQueued = false;
      this.dispatchEvent(new Event("change"));
    });
  }
}
