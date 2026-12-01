function queueError(code, message) {
    return Object.assign(new Error(message), { code });
}
export class JobQueue {
    constructor(concurrency = 2, maxWaiting = 12, maxWaitMs = 180000) {
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 ||
            !Number.isSafeInteger(maxWaiting) || maxWaiting < 0 ||
            !Number.isSafeInteger(maxWaitMs) || maxWaitMs < 1) throw new RangeError('Invalid queue limits');
        this.concurrency = concurrency;
        this.maxWaiting = maxWaiting;
        this.maxWaitMs = maxWaitMs;
        this.active = 0;
        this.waiting = [];
        this.closed = false;
        this.counts = {accepted:0, completed:0, failed:0, rejected:0, expired:0, cancelled:0};
    }
    snapshot() {
        return {active:this.active, waiting:this.waiting.length, concurrency:this.concurrency, maxWaiting:this.maxWaiting, ...this.counts};
    }
    run(fn, {scope} = {}) {
        if (this.closed) return Promise.reject(queueError('QUEUE_CANCELLED','Cola cerrada'));
        if (this.active >= this.concurrency && this.waiting.length >= this.maxWaiting) {
            this.counts.rejected++;
            return Promise.reject(queueError('QUEUE_BUSY','El bot está ocupado. Intenta nuevamente.'));
        }
        this.counts.accepted++;
        return new Promise((resolve, reject) => {
            const job = {fn, scope, resolve, reject, deadline:Date.now()+this.maxWaitMs};
            this.waiting.push(job);
            job.timer = setTimeout(() => {
                const i = this.waiting.indexOf(job);
                if (i < 0) return;
                this.waiting.splice(i,1);
                this.expire(job);
            }, this.maxWaitMs);
            job.timer.unref?.();
            this.drain();
        });
    }
    expire(job) {
        clearTimeout(job.timer);
        this.counts.expired++;
        job.reject(queueError('QUEUE_EXPIRED','La espera fue demasiado larga. Intenta nuevamente.'));
    }
    cancelPending(scope) {
        const kept = [];
        for (const job of this.waiting) {
            if (job.scope !== scope) { kept.push(job); continue; }
            this.cancel(job);
        }
        this.waiting = kept;
    }
    cancel(job) {
        clearTimeout(job.timer);
        this.counts.cancelled++;
        job.reject(queueError('QUEUE_CANCELLED','Conexión anterior o cierre del bot'));
    }
    close() {
        this.closed = true;
        for (const job of this.waiting) this.cancel(job);
        this.waiting = [];
    }
    drain() {
        while (!this.closed && this.active < this.concurrency && this.waiting.length) {
            const job = this.waiting.shift();
            clearTimeout(job.timer);
            if (Date.now() >= job.deadline) { this.expire(job); continue; }
            this.active++;
            const finish = (ok, value) => {
                this.active--;
                this.counts[ok?'completed':'failed']++;
                this.drain();
                if (ok) job.resolve(value); else job.reject(value);
            };
            Promise.resolve().then(job.fn).then(v=>finish(true,v),e=>finish(false,e));
        }
    }
}
