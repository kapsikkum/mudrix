export type AppPermission = 'microphone' | 'camera' | 'location';
export type PermissionChoice = 'ask' | 'allow' | 'block';
export type PermissionChoices = Record<AppPermission, PermissionChoice>;

export interface PermissionGateDeps {
  read: () => Promise<PermissionChoices>;
  save: (choices: Partial<PermissionChoices>) => Promise<unknown>;
  /** Puts the question to the person; false when they turned it down for now. */
  ask: (permissions: AppPermission[]) => Promise<boolean>;
}

/**
 * Whether the app may use these now. Asks about the ones without an answer yet, one question at a
 * time: two parts of the app wanting the microphone at once get the same answer.
 */
export function createPermissionGate({ read, save, ask }: PermissionGateDeps) {
  let last: Promise<unknown> = Promise.resolve();

  const check = async (permissions: AppPermission[]): Promise<boolean> => {
    const choices = await read();
    if (permissions.some((permission) => choices[permission] === 'block')) return false;
    const open = permissions.filter((permission) => choices[permission] !== 'allow');
    if (open.length === 0) return true;
    if (!(await ask(open))) return false;
    await save(Object.fromEntries(open.map((permission) => [permission, 'allow'])));
    return true;
  };

  return (permissions: AppPermission[]): Promise<boolean> => {
    const result = last.then(() => check(permissions));
    last = result.catch(() => {});
    return result;
  };
}

/** What a `getUserMedia` call would use. */
export function mediaPermissions(constraints?: MediaStreamConstraints): AppPermission[] {
  const permissions: AppPermission[] = [];
  if (constraints?.audio) permissions.push('microphone');
  if (constraints?.video) permissions.push('camera');
  return permissions;
}
