type Transition = { skipTransition: () => void; finished: Promise<unknown>; ready?: Promise<unknown> };
export type StartPageTransition = (update: () => void) => Transition;

/** Only the latest navigation may commit, even if a snapshot callback was deferred. */
export class PageTransition {
  private generation = 0;
  private active?: Transition;

  cancel() {
    this.generation++;
    this.active?.skipTransition();
    this.active = undefined;
  }

  run(update: () => void, reduce: boolean, start?: StartPageTransition) {
    this.cancel();
    const generation = this.generation;
    let committed = false;
    const commit = () => {
      if (committed || generation !== this.generation) return;
      committed = true;
      update();
    };
    if (reduce || !start) { commit(); return; }
    try {
      const transition = start(commit);
      this.active = transition;
      void transition.ready?.catch(() => {});
      void transition.finished.catch(() => {}).finally(() => {
        if (this.active === transition) this.active = undefined;
      });
    } catch { commit(); }
  }
}
