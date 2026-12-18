import { useRef, useState } from "react";
import { createRunner, type RunState, type Sleep, type Task } from "./runner";

/** Holds one batch run for a screen: start it, watch its state, control it. */
export function useRunner(sleep?: Sleep) {
  const [state, setState] = useState<RunState | null>(null);
  const runner = useRef<ReturnType<typeof createRunner> | null>(null);
  return {
    state,
    start(tasks: Task[]) {
      runner.current = createRunner(tasks, setState, sleep);
      setState(runner.current.state());
      return runner.current.start();
    },
    controls: {
      pause: () => runner.current?.pause(),
      resume: () => runner.current?.resume(),
      stop: () => runner.current?.stop(),
      retryFailed: () => void runner.current?.retryFailed(),
    },
    clear: () => setState(null),
  };
}
