import type { MudrixClient } from '@mudrix/core';
import { applyAccountData } from '@/app/data/accountData';
import { USER_PACK } from '@/app/features/settings/emojis/imagePackTypes';
import { cosmeticKindOf, type CosmeticKind } from '@/util/cosmeticPacks';

/**
 * The personal pack: one account data event with a person's own emoji, stickers and cosmetics.
 * Everything here changes only what it is asked to and keeps the rest as it was.
 */
export type PersonalPack = Record<string, unknown>;
type Images = Record<string, Record<string, unknown>>;
type PackAccount = Pick<MudrixClient, 'accountData' | 'setAccountData'>;

const DEFAULT_USAGE = ['emoticon', 'sticker'];
const MB = 1024 * 1024;

const USAGE: Record<CosmeticKind, string> = {
  decoration: 'profile_decoration',
  effect: 'profile_effect',
  nameplate: 'nameplate',
  profile_frame: 'profile_frame',
};

export const COSMETIC_MAX_MB: Record<CosmeticKind, number> = {
  decoration: 10,
  effect: 15,
  nameplate: 10,
  profile_frame: 15,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const imagesOf = (pack: PersonalPack): Images =>
  isObject(pack.images) ? (pack.images as Images) : {};

const defined = (fields: object) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

const packUsageOf = (pack: PersonalPack): string[] => {
  const usage = isObject(pack.pack) ? pack.pack.usage : undefined;
  return Array.isArray(usage) && usage.length > 0 ? (usage as string[]) : DEFAULT_USAGE;
};

const kindOf = (pack: PersonalPack, image: Record<string, unknown>): CosmeticKind | null => {
  const usage = Array.isArray(image?.usage) ? (image.usage as string[]) : [];
  return cosmeticKindOf(usage.length > 0 ? usage : packUsageOf(pack));
};

/** PNG (and APNG), GIF or WebP by the file's first bytes; null for anything else */
export function cosmeticImageType(bytes: Uint8Array): string | null {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (text(1, 4) === 'PNG' && bytes[0] === 0x89) return 'image/png';
  if (text(0, 4) === 'GIF8') return 'image/gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export type CosmeticFileProblem = 'unsupported' | 'tooLarge';

export function checkCosmeticFile(
  kind: CosmeticKind,
  bytes: Uint8Array
): { mimetype: string } | { problem: CosmeticFileProblem } {
  const mimetype = cosmeticImageType(bytes);
  if (!mimetype) return { problem: 'unsupported' };
  if (bytes.byteLength > COSMETIC_MAX_MB[kind] * MB) return { problem: 'tooLarge' };
  return { mimetype };
}

function freeShortcode(taken: Record<string, unknown>, wanted: string): string {
  let shortcode = wanted;
  for (let n = 1; shortcode in taken; n += 1) shortcode = `${wanted}_${n}`;
  return shortcode;
}

export function addCosmetic(
  pack: PersonalPack | null,
  kind: CosmeticKind,
  { url, fileName, mimetype }: { url: string; fileName: string; mimetype: string }
): PersonalPack {
  const content = pack ?? {};
  const images = imagesOf(content);
  const name = fileName.replace(/\.[^.]+$/, '') || fileName;
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || kind;
  return {
    ...content,
    pack: isObject(content.pack)
      ? content.pack
      : { display_name: 'personal', usage: DEFAULT_USAGE },
    images: {
      ...images,
      [freeShortcode(images, base)]: { url, usage: [USAGE[kind]], body: name, mimetype },
    },
  };
}

export function renameCosmetic(pack: PersonalPack | null, url: string, name: string): PersonalPack {
  const content = pack ?? {};
  return {
    ...content,
    images: Object.fromEntries(
      Object.entries(imagesOf(content)).map(([shortcode, image]) => [
        shortcode,
        image?.url === url && kindOf(content, image) ? { ...image, body: name } : image,
      ])
    ),
  };
}

/** Takes a cosmetic out; an emoji or sticker that uses the same picture stays */
export function removeCosmetic(pack: PersonalPack | null, url: string): PersonalPack {
  const content = pack ?? {};
  return {
    ...content,
    images: Object.fromEntries(
      Object.entries(imagesOf(content)).filter(
        ([, image]) => image?.url !== url || !kindOf(content, image)
      )
    ),
  };
}

/** Replaces the emoji and stickers with an edited set, and leaves the cosmetics alone */
export function replaceEmoji(
  pack: PersonalPack | null,
  edited: {
    displayName: string;
    usage: string[];
    images: Record<string, object>;
    avatarUrl?: string;
    attribution?: string;
  }
): PersonalPack {
  const content = pack ?? {};
  const before = imagesOf(content);
  const {
    avatar_url: _icon,
    attribution: _source,
    ...info
  } = isObject(content.pack) ? content.pack : {};
  const images: Images = {};
  for (const [shortcode, image] of Object.entries(edited.images)) {
    const { usage, ...rest }: Record<string, unknown> = { ...before[shortcode], ...defined(image) };
    const own = Array.isArray(usage) && usage.length > 0;
    images[shortcode] = own ? { ...rest, usage } : rest;
  }
  for (const [shortcode, image] of Object.entries(before)) {
    const kind = kindOf(content, image);
    if (!kind) continue;
    // The pack's own usage may have changed, so what this one is has to be written on it
    const usage =
      Array.isArray(image.usage) && image.usage.length > 0 ? image.usage : [USAGE[kind]];
    images[freeShortcode(images, shortcode)] = { ...image, usage };
  }
  return {
    ...content,
    pack: {
      ...info,
      ...defined({
        display_name: edited.displayName,
        usage: edited.usage,
        avatar_url: edited.avatarUrl || undefined,
        attribution: edited.attribution || undefined,
      }),
    },
    images,
  };
}

/** The pack could not be read, so nothing was written */
export class PersonalPackUnreadable extends Error {
  constructor(cause: unknown) {
    super('could not read the personal pack', { cause });
    this.name = 'PersonalPackUnreadable';
  }
}

const queues = new WeakMap<PackAccount, Promise<unknown>>();

/**
 * Changes the pack as the server has it now. One change waits for the last, so two uploads in a
 * row both stay, and a pack that can't be read is never overwritten.
 */
export function changePersonalPack(
  client: PackAccount,
  change: (pack: PersonalPack | null) => PersonalPack
): Promise<void> {
  const run = async () => {
    let current: unknown;
    try {
      current = await client.accountData(USER_PACK);
    } catch (error) {
      throw new PersonalPackUnreadable(error);
    }
    const pack = current ?? null;
    if (pack !== null && (!isObject(pack) || !isObject(pack.images ?? {}))) {
      throw new PersonalPackUnreadable('not a pack');
    }
    const next = change(pack);
    await client.setAccountData(USER_PACK, next);
    applyAccountData(client, USER_PACK, next);
  };
  const next = (queues.get(client) ?? Promise.resolve()).then(run, run);
  queues.set(client, next);
  return next;
}
