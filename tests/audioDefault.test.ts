import { describe, expect, it } from 'vitest';
import { AlpineAudio } from '../src/audio/AlpineAudio.ts';

describe('AlpineAudio defaults & render-pause safety', () => {
  it('defaults to muted on startup', () => {
    const audio = new AlpineAudio();
    expect(audio.isMuted()).toBe(true);
  });

  it('toggles mute cleanly without browser AudioContext and accepts render-pause calls', () => {
    const audio = new AlpineAudio();
    expect(audio.toggleMute()).toBe(false);
    expect(audio.isMuted()).toBe(false);

    expect(() => audio.setRenderPaused(true)).not.toThrow();
    expect(() => audio.setRenderPaused(false)).not.toThrow();

    expect(audio.toggleMute()).toBe(true);
    expect(audio.isMuted()).toBe(true);
  });
});
