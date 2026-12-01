import type { VideoFrameOrder, VideoFrameOrderResult } from 'libneovideo.so';

export class OrderedVideoInput {
  private order?: VideoFrameOrder;
  private timer?: number;
  private readonly create: () => VideoFrameOrder;
  private readonly deliver: (frame: Uint8Array) => void;

  constructor(create: () => VideoFrameOrder, deliver: (frame: Uint8Array) => void) {
    this.create = create;
    this.deliver = deliver;
  }

  push(frame: Uint8Array): void {
    if (this.order === undefined) this.order = this.create();
    const order = this.order;
    this.accept(order, order.push(frame));
  }

  reset(): void {
    this.clearTimer();
    this.order = undefined;
  }

  private accept(order: VideoFrameOrder, batch: VideoFrameOrderResult): void {
    if (this.order !== order) return;
    if (batch.delayMs < 0) {
      this.clearTimer();
    } else if (this.timer === undefined) {
      // The oldest pending picture owns the deadline. New arrivals may resolve
      // it but must never postpone it. A drain can report the next deadline.
      const timer = setTimeout((): void => {
        if (this.order !== order || this.timer !== timer) return;
        this.timer = undefined;
        this.accept(order, order.drain());
      }, batch.delayMs);
      this.timer = timer;
    }
    for (const bytes of batch.frames) {
      if (this.order !== order) return;
      this.deliver(new Uint8Array(bytes));
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
