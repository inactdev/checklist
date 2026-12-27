// Stands in for Workers AI in the tests. It passes each call on to the test,
// which catches it as it does the calls to Claude, and says what comes back.
import { WorkerEntrypoint } from 'cloudflare:workers';

export default class extends WorkerEntrypoint {
  async run(model, input) {
    const response = await fetch('https://workers-ai.test/run', { method: 'POST', body: JSON.stringify({ model, input }) });
    const reply = await response.json();
    if (reply.error) throw new Error(reply.error);
    return reply;
  }
}
