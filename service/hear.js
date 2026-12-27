// Turns what was said on the Talk button into words, with Cloudflare's copy of
// Whisper. The recording is not kept.
import { Refused } from './refused.js';

const MODEL = '@cf/openai/whisper-large-v3-turbo';

// `ai` is Cloudflare's Workers AI. `audio` is the recording as base64 text, sent
// by a signed-in device. Returns { text }.
export async function hear(ai, { audio }) {
  if (typeof audio !== 'string' || !audio) throw new Refused(400, 'That isn’t a recording.');
  let result;
  try {
    // vad_filter drops silence, which Whisper otherwise tends to make words from.
    result = await ai.run(MODEL, { audio, language: 'en', vad_filter: true });
  } catch (error) {
    // 3036: the free daily allowance is used up. It starts again at midnight UTC.
    if (/\b3036\b|daily free allocation/.test(error.message)) {
      throw new Refused(429, 'Today’s free talking time is used up. You can still type.');
    }
    console.error('hear', error.message);
    throw new Refused(502, 'Your sync service couldn’t turn that into words. Try again.');
  }
  // 2000 is as much as the talking box takes.
  const text = result?.text?.trim().slice(0, 2000);
  if (!text) throw new Refused(422, 'Didn’t hear any words. Tap Talk and try again.');
  return { text };
}
