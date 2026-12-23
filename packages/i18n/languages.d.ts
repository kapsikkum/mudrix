type Tree = { [key: string]: string | Tree };

export const SOURCE: string;
export function baseKey(key: string): string;
export function flatten(node: Tree, prefix?: string): [string, string][];
