// The safety check's routes (tulmi/src/routes/bots/botsCodeSafety.ts), the same calls the app's page makes. `lines` asks for the
// page as the server words it for a terminal: { lines, choices: [{ id, words }] }.

"use strict";

function safetyApi(client, projectId) {
  const project = `/v1/bots/code/projects/${encodeURIComponent(projectId)}/safety`;
  const run = (id, tail = "") => `/v1/bots/code/safety/${encodeURIComponent(id)}${tail}`;
  const long = { timeoutMs: 180_000 };
  return {
    /** The project's page: what a check would read, or its latest check { state, run: { id, v }, progress, steps, can }. */
    page: (o = {}) => client.get(project, { ...long, ...o }),
    /** The same page as lines, with what can be done next. */
    lines: (o = {}) => client.get(`${project}?as=lines`, { ...long, ...o }),
    /** Starts a check: { run, jobId }. */
    start: () => client.post(project, {}, long),
    /** One finding, as lines. */
    one: (id, no) => client.get(run(id, `/findings/${Number(no)}?as=lines`), long),
    /** What was read and what was not, a page of files at a time, as lines. */
    cover: (id, page = 1) => client.get(run(id, `/coverage?page=${Number(page)}&as=lines`), long),
    /** Fixes the picked ones: `picks` as it was typed, `v` the version of the list the person saw. { jobId, findings } */
    fix: (id, v, picks) => client.post(run(id, "/fix"), { v, picks }, long),
    /** Reads what the check did not get to. { run, jobId } */
    carryOn: (id) => client.post(run(id, "/carry-on"), {}, long),
    stop: (id) => client.post(run(id, "/stop"), {}, long),
  };
}

module.exports = { safetyApi };
