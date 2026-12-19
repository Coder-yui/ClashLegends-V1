import type { Catalog } from "../platform/api";

import { preloadModels } from "../models/downloads";

export let preparedGameVersion: string | undefined;
let version: string | undefined;

export async function prepareGame(
  startup: NonNullable<Catalog["startup"]>,
  report: (completed: number, total: number) => void,
) {
  if (startup.assetVersion !== version) {
    preparedGameVersion = undefined;
    version = startup.assetVersion;
  }
  if (preparedGameVersion === version) return;
  const tasks: Promise<unknown>[] = [
    import("../models/index"),
    import("../generated/ltk-particles"),
    ...preloadModels(startup.models, startup.assetVersion),
  ];
  let completed = 0;
  report(completed, tasks.length);
  await Promise.all(tasks.map((task) => task.then(() => report(++completed, tasks.length))));
  if (version === startup.assetVersion) preparedGameVersion = version;
}
