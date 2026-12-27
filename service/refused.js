// A request the sync service turns down. The message is shown to the person.
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
