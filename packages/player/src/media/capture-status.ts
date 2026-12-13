import type { CaptureClient } from "./capture-client.js";

/** Adobe documents consent changes, not each transport reopen, as status events. */
export class CaptureStatus {
  muted = true;
  private reported: boolean | null = null;
  private pending = false;

  constructor(
    private readonly s: CaptureClient,
    private readonly kind: "Camera" | "Microphone",
  ) {}

  /** Whether the script has been told of the grant, which its device's data must not precede. */
  get unmutedReported(): boolean {
    return this.reported === false;
  }

  set(muted: boolean): void {
    this.muted = muted;
    if (this.pending || this.s.destroyed || this.reported === muted) {
      return;
    }

    this.pending = true;
    this.s.defer(() => {
      this.pending = false;
      if (this.s.destroyed || this.reported === this.muted) {
        return;
      }

      this.reported = this.muted;
      this.s.status(`${this.kind}.${this.muted ? "Muted" : "Unmuted"}`);
    });
  }

  /** Revocation is news only to a script whose device was opened or told of a decision. */
  revoke(opened: boolean): void {
    if (!opened && this.reported === null && !this.pending) {
      this.muted = true;
      return;
    }

    this.set(true);
  }

  unavailable(): void {
    this.s.defer(() => {
      if (!this.s.destroyed) {
        this.s.status(`${this.kind}.Unavailable`);
      }
    });
  }
}
