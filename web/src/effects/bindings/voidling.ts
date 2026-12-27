// One portal per batch. The flash stays at each birth site, while Avatar1
// belongs to that child even after the portal or the summoner is gone.
export const voidlingBirth = {
  portalSeconds: 1.5,
  flash: "malzahar/spawn",
  flashDelay: .25,
  surface: "malzahar/spawn_override",
  surfaceSeconds: 2,
} as const;
