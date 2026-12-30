// The microphone, for the Talk button. It records one thing said, then turns the
// microphone off. The recording is only handed on, never saved.

// So that a recording nobody ends stops by itself.
const LONGEST = 60_000;

// Resolves once recording has started, with `stop()` to end it and `said`, a
// promise of the recording. Throws if the microphone did not start.
export async function record() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  try {
    // Plenty for speech, and quick to send with a weak signal.
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    let timer;
    const said = new Promise((resolve) => {
      recorder.onstop = () => {
        clearTimeout(timer);
        release();
        resolve(new Blob(chunks, { type: recorder.mimeType }));
      };
    });
    recorder.start();
    const stop = () => recorder.state !== 'inactive' && recorder.stop();
    timer = setTimeout(stop, LONGEST);
    return { stop, said };
  } catch (error) {
    release();
    throw error;
  }
}
