// A microphone test, to find out on a real iPhone whether the app on the Home
// Screen can record time after time. The recording is played back on the phone
// and then forgotten: it is never sent or saved.

const $ = (id) => document.getElementById(id);

let recorder = null; // set while recording
let waiting = false; // for the phone to hand over the microphone
let visit = 0; // goes up on leaving the screen, to drop what was under way
let count = 0; // recordings since the app was opened

function showButton() {
  $('mic-button').textContent = waiting ? 'Waiting for the microphone…' : recorder ? 'Stop' : 'Record';
  $('mic-button').disabled = waiting;
}

function forget() {
  const player = $('mic-player');
  if (player.src) URL.revokeObjectURL(player.src);
  player.removeAttribute('src');
  player.load();
  player.hidden = true;
  $('mic-message').textContent = '';
}

// Turns the microphone off.
const release = (stream) => stream?.getTracks().forEach((track) => track.stop());

async function record() {
  const mine = visit;
  let stream;
  forget();
  waiting = true;
  showButton();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (mine !== visit) return release(stream);
    const chunks = [];
    const started = Date.now();
    const next = new MediaRecorder(stream);
    next.ondataavailable = (event) => chunks.push(event.data);
    next.onstop = () => {
      release(stream);
      if (mine !== visit) return;
      recorder = null;
      showButton();
      play(new Blob(chunks, { type: next.mimeType }), Math.round((Date.now() - started) / 1000));
    };
    next.start();
    recorder = next;
  } catch (error) {
    release(stream);
    // The error's name says what went wrong, which is what a test is for.
    if (mine === visit) $('mic-message').textContent = `The microphone did not start (${error.name}).`;
  }
  if (mine !== visit) return;
  waiting = false;
  showButton();
}

function play(recording, seconds) {
  count++;
  if (!recording.size) {
    $('mic-message').textContent = `Recording ${count} is empty: nothing was recorded.`;
    return;
  }
  $('mic-message').textContent =
    `Recording ${count}: ${seconds} seconds, ${Math.ceil(recording.size / 1000)} KB. You should hear it now. If not, press play.`;
  const player = $('mic-player');
  player.src = URL.createObjectURL(recording);
  player.hidden = false;
  player.play().catch(() => {}); // the phone may want the tap on play
}

$('mic-button').addEventListener('click', () => (recorder ? recorder.stop() : record()));

// For leaving the screen: stops recording and drops what was recorded.
export function leave() {
  visit++;
  recorder?.stop();
  recorder = null;
  waiting = false;
  forget();
  showButton();
}
