/**
 * One shared audio element per cue slot, replaced per request so playback
 * always restarts. Cues are bundled; voice lines arrive as media:// URLs.
 */

let cueAudio: HTMLAudioElement | null = null
let voiceAudio: HTMLAudioElement | null = null

function play(kind: 'cue' | 'voice', src: string): HTMLAudioElement {
  const previous = kind === 'cue' ? cueAudio : voiceAudio
  previous?.pause()
  const audio = new Audio(src)
  if (kind === 'cue') cueAudio = audio
  else voiceAudio = audio
  try {
    // Missing or blocked audio must never break the UI.
    void audio.play()?.catch?.(() => undefined)
  } catch {
    // Some environments (tests) have no audio backend at all.
  }
  return audio
}

export function playCue(name: 'stamp' | 'tear' | 'reveal' | 'new'): void {
  play('cue', `/sounds/${name}.wav`)
}

/** Play a cue, then a voice line after a fixed beat (cues are short). */
export function playCueThen(
  name: 'stamp' | 'tear' | 'reveal' | 'new',
  voiceUrl: string | null,
  delayMs = 350
): void {
  playCue(name)
  if (voiceUrl) {
    setTimeout(() => play('voice', voiceUrl), delayMs)
  }
}

export function stopAllAudio(): void {
  cueAudio?.pause()
  voiceAudio?.pause()
}
