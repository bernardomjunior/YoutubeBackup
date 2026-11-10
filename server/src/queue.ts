// End of the chain: every queued task starts only after the previous one has settled
let tail: Promise<unknown> = Promise.resolve()

/**
 * Runs `task` after every previously queued task has finished, so downloads, tagging and file
 * moves never overlap. Returns the task's result; a failing task rejects its own promise
 * only and does not stop the tasks queued after it.
 *
 * Do not call this from inside a queued task and await the result: it would wait on itself.
 */
export function enqueue<T>(task: () => Promise<T>): Promise<T> {
	const run = tail.then(task)
	tail = run.catch(() => { })
	return run
}
