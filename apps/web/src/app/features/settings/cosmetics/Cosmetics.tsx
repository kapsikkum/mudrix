import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  DotsThreeIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  UploadSimpleIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { showCosmeticPacksAtom } from '@/app/store/atoms';
import { Button, IconButton } from '@/app/components/Button';
import { Input } from '@/app/components/Input';
import { Spinner } from '@/app/components/Spinner';
import { ToggleRow } from '@/app/components/Toggle';
import {
  SETTINGS_ASIDE_QUERY,
  SettingsAsideContext,
} from '@/app/components/Settings/SettingsAside';
import * as panelCss from '@/app/components/Settings/Settings.css';
import { ProfilePreview } from '@/app/features/profile/ProfilePreview';
import { useRoomNames } from '@/app/features/settings/emojis/roomNames';
import { useContextMenu } from '@/app/hooks/useContextMenu';
import { COSMETIC_FILE_ACCEPT, useCosmeticUploads } from '@/app/hooks/useCosmeticUploads';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useToast } from '@/app/hooks/useToast';
import { lookupPackImage, setPackAdded, useCosmeticCatalog } from '@/app/hooks/useUserPacks';
import { useWornCosmetics } from '@/app/hooks/useWornCosmetics';
import {
  COSMETIC_KINDS,
  cosmeticValueOf,
  packItemsOfKind,
  type CosmeticKind,
  type CosmeticPack,
  type CosmeticPackItem,
} from '@/util/cosmeticPacks';
import { getErrorMessage } from '@/util/error';
import { COSMETIC_MAX_MB } from '@/util/personalPack';
import { builtinCosmetics } from './builtins';
import { CosmeticTile } from './CosmeticTile';
import * as css from './Cosmetics.css';

/** A pack can hold hundreds; this many show until you ask for the rest */
const FIRST_ITEMS = 24;
const SEARCH_FROM = 12;

function ItemGrid({
  items,
  kind,
  first,
  children,
}: {
  items: CosmeticPackItem[];
  kind: CosmeticKind;
  /** A tile in front of the items */
  first?: ReactNode;
  children: (item: CosmeticPackItem) => ReactNode;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST_ITEMS);
  return (
    <>
      <ul className={kind === 'nameplate' ? css.gridWide : css.grid}>
        {first}
        {shown.map(children)}
      </ul>
      {shown.length < items.length && (
        <Button variant="secondary" size="sm" className={css.showAll} onClick={() => setAll(true)}>
          {t('settings.cosmetics.showAll', { total: items.length })}
        </Button>
      )}
    </>
  );
}

function CosmeticsPage({ client }: { client: MudrixClient }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [kind, setKind] = useState<CosmeticKind>('decoration');
  const [query, setQuery] = useState('');
  const [over, setOver] = useState(false);
  const [showPacks, setShowPacks] = useAtom(showCosmeticPacksAtom);
  const catalog = useCosmeticCatalog(client);
  const roomNames = useRoomNames();
  const { urls, drafts, wear, supported, loading: supportLoading } = useWornCosmetics(client);
  const uploads = useCosmeticUploads(client, kind);
  const { openContextMenu } = useContextMenu();
  const fileRef = useRef<HTMLInputElement>(null);
  const builtins = useMemo(() => builtinCosmetics(t), [t]);
  const disabled = !supported && !supportLoading;
  const aside = useContext(SettingsAsideContext);
  const floating = useMediaQuery(SETTINGS_ASIDE_QUERY) && aside !== null;

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const uploaded = await uploads.upload(files);
    // One file is one you want to wear; several are a collection to pick from
    if (files.length === 1 && uploaded.length === 1 && !disabled) await wear(kind, uploaded[0]);
  };

  const uploadRef = useRef(uploadFiles);
  uploadRef.current = uploadFiles;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void uploadRef.current(files);
    };
    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, []);

  const needle = query.trim().toLowerCase();
  const matching = (items: CosmeticPackItem[], packName = '') =>
    needle && !packName.toLowerCase().includes(needle)
      ? items.filter((item) => item.name.toLowerCase().includes(needle))
      : items;
  const packGroups = (packs: CosmeticPack[]) =>
    packs
      .map((pack) => ({ pack, items: matching(packItemsOfKind(pack, kind), pack.displayName) }))
      .filter(({ items }) => items.length > 0);

  const ownAll = catalog.uploads ? packItemsOfKind(catalog.uploads, kind) : [];
  const own = matching(ownAll);
  const added = packGroups(catalog.added);
  const builtin = matching(builtins[kind]);
  const more = packGroups(catalog.more);
  const nothing = own.length + added.length + builtin.length + more.length === 0;
  const total = [catalog.uploads, ...catalog.added, ...catalog.more].reduce(
    (sum, pack) => sum + (pack ? packItemsOfKind(pack, kind).length : 0),
    builtins[kind].length
  );

  const press = (item: CosmeticPackItem) =>
    void wear(item.kind, item.url === urls[item.kind] ? null : cosmeticValueOf(item));

  const nameOf = (of: CosmeticKind, url: string) => {
    const packs = [catalog.uploads, ...catalog.added, ...catalog.more];
    return (
      builtins[of].find((item) => item.url === url)?.name ??
      packs.flatMap((pack) => pack?.items ?? []).find((i) => i.kind === of && i.url === url)
        ?.name ??
      lookupPackImage(client, url)?.name ??
      t(`settings.cosmetics.kindPlural.${of}`)
    );
  };

  const changePack = async (pack: CosmeticPack, add: boolean) => {
    if (!pack.roomId) return;
    try {
      await setPackAdded(client, { roomId: pack.roomId, stateKey: pack.stateKey }, add);
    } catch (error) {
      toast.error(t('common.saveFailed', { error: getErrorMessage(error) }));
    }
  };

  const openMenu = (event: React.MouseEvent, item: CosmeticPackItem) =>
    openContextMenu(event, [
      {
        label: t('common.rename'),
        icon: <PencilSimpleIcon size={14} />,
        onClick: () => void uploads.rename(item.url, item.name),
      },
      {
        label: t('common.delete'),
        icon: <TrashIcon size={14} />,
        danger: true,
        onClick: () =>
          void uploads.remove(
            item.url,
            item.name,
            item.url === urls[kind] ? () => wear(kind, null) : undefined
          ),
      },
    ]);

  const tile = (item: CosmeticPackItem) => (
    <CosmeticTile
      key={`${item.kind}/${item.shortcode}`}
      client={client}
      item={item}
      worn={item.url === urls[kind]}
      disabled={disabled}
      onPress={press}
    />
  );

  const packSection = (pack: CosmeticPack, items: CosmeticPackItem[], isAdded: boolean) => (
    <section key={`${pack.roomId}/${pack.stateKey}`} className={css.group}>
      <div className={css.groupHeader}>
        <h4 className={css.groupTitle}>
          <bdi>{pack.displayName}</bdi>
          <bdi className={css.groupSource}>{roomNames.get(pack.roomId ?? '')}</bdi>
        </h4>
        {isAdded ? (
          <IconButton
            size="sm"
            tooltip={t('settings.cosmetics.removePack', { name: pack.displayName })}
            aria-label={t('settings.cosmetics.removePack', { name: pack.displayName })}
            onClick={() => void changePack(pack, false)}
          >
            <XIcon size={14} />
          </IconButton>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={t('settings.cosmetics.addPack', { name: pack.displayName })}
            onClick={() => void changePack(pack, true)}
          >
            <PlusIcon size={14} />
            {t('common.add')}
          </Button>
        )}
      </div>
      <ItemGrid key={kind} items={items} kind={kind}>
        {tile}
      </ItemGrid>
    </section>
  );

  const onTabKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const tabs = [...(event.currentTarget.parentElement?.children ?? [])] as HTMLElement[];
    const count = COSMETIC_KINDS.length;
    const next = (COSMETIC_KINDS.indexOf(kind) + step + count) % count;
    setKind(COSMETIC_KINDS[next]);
    tabs[next]?.focus();
  };

  const preview = (
    <div className={floating ? css.floating : css.inPage}>
      <ProfilePreview
        client={client}
        draft={drafts}
        only={floating ? undefined : kind === 'nameplate' ? 'row' : 'card'}
      />
      <ul className={css.worn}>
        {(floating ? COSMETIC_KINDS : [kind]).map((k) => {
          const url = urls[k];
          if (!url) return null;
          const name = nameOf(k, url);
          return (
            <li key={k} className={css.wornRow}>
              <span className={css.wornKind}>{t(`settings.cosmetics.kind.${k}`)}</span>
              <bdi className={css.name} title={name}>
                {name}
              </bdi>
              <IconButton
                size="xs"
                tooltip={t('settings.cosmetics.takeOff', { name })}
                aria-label={t('settings.cosmetics.takeOff', { name })}
                onClick={() => void wear(k, null)}
              >
                <XIcon size={12} />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </div>
  );

  const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes('Files');

  return (
    <div
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        void uploadFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <h2 className={panelCss.panelTitle}>{t('settings.cosmetics.title')}</h2>
      <p className={panelCss.settingNote} style={{ marginBottom: 16 }}>
        {t('settings.cosmetics.note')}
      </p>
      {disabled && (
        <p className={panelCss.settingNote} style={{ marginBottom: 16 }}>
          {t('settings.account.extendedProfileUnsupported')}
        </p>
      )}
      {!showPacks && (
        <div className={css.notice}>
          <span className={panelCss.settingNote}>{t('settings.cosmetics.packsOff')}</span>
          <Button variant="secondary" size="sm" onClick={() => setShowPacks(true)}>
            {t('common.show')}
          </Button>
        </div>
      )}

      {floating ? createPortal(preview, aside) : preview}

      <div className={css.tabs} role="tablist">
        {COSMETIC_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={k === kind}
            tabIndex={k === kind ? 0 : -1}
            className={css.tab}
            onClick={() => setKind(k)}
            onKeyDown={onTabKey}
          >
            {t(`settings.cosmetics.tab.${k}`)}
          </button>
        ))}
      </div>
      {total > SEARCH_FROM && (
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('settings.cosmetics.search')}
          aria-label={t('settings.cosmetics.search')}
        />
      )}

      <input
        ref={fileRef}
        type="file"
        multiple
        accept={COSMETIC_FILE_ACCEPT}
        className={panelCss.hiddenInput}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void uploadFiles(files);
        }}
      />
      {(!needle || own.length > 0) && (
        <section className={css.group}>
          <div className={css.groupHeader}>
            <h4 className={css.groupTitle}>{t('profile.cosmetics.myUploads')}</h4>
          </div>
          <ItemGrid
            key={kind}
            items={own}
            kind={kind}
            first={
              needle ? undefined : (
                <li>
                  <button
                    type="button"
                    className={css.upload}
                    data-over={over || undefined}
                    aria-busy={uploads.uploading || undefined}
                    onClick={() => fileRef.current?.click()}
                  >
                    {uploads.uploading ? <Spinner size="sm" /> : <UploadSimpleIcon size={20} />}
                    {t(over ? 'settings.cosmetics.dropHere' : 'settings.emojisStickers.upload')}
                    <span className={css.uploadLimit}>
                      {t('settings.cosmetics.uploadLimit', { mb: COSMETIC_MAX_MB[kind] })}
                    </span>
                  </button>
                </li>
              )
            }
          >
            {(item) => (
              <CosmeticTile
                key={`${item.kind}/${item.shortcode}`}
                client={client}
                item={item}
                worn={item.url === urls[kind]}
                disabled={disabled}
                animated
                onPress={press}
                onMenu={openMenu}
                menu={
                  <IconButton
                    size="sm"
                    aria-label={`${t('common.more')}: ${item.name}`}
                    tooltip={t('common.more')}
                    aria-haspopup="menu"
                    onClick={(event) => openMenu(event, item)}
                  >
                    <DotsThreeIcon size={18} weight="bold" />
                  </IconButton>
                }
              />
            )}
          </ItemGrid>
        </section>
      )}

      {added.map(({ pack, items }) => packSection(pack, items, true))}

      {builtin.length > 0 && (
        <section className={css.group}>
          <div className={css.groupHeader}>
            <h4 className={css.groupTitle}>{t('profile.cosmetics.builtin')}</h4>
          </div>
          <ItemGrid key={kind} items={builtin} kind={kind}>
            {tile}
          </ItemGrid>
        </section>
      )}

      {more.length > 0 && (
        <>
          <div className={panelCss.divider} />
          <h3 className={panelCss.sectionTitle} style={{ margin: 0 }}>
            {t('settings.cosmetics.more')}
          </h3>
          {more.map(({ pack, items }) => packSection(pack, items, false))}
        </>
      )}
      {catalog.error ? (
        <div className={css.notice} style={{ marginTop: 24 }}>
          <span className={panelCss.settingNote}>
            {t('settings.emojisStickers.packsLoadFailed')}
          </span>
          <Button variant="secondary" size="sm" onClick={catalog.retry}>
            {t('common.retry')}
          </Button>
        </div>
      ) : (
        needle &&
        nothing && (
          <p className={panelCss.settingNote} style={{ marginTop: 24 }}>
            {t('common.noResults')}
          </p>
        )
      )}

      <div className={panelCss.divider} />
      <ToggleRow
        label={t('settings.cosmetics.showPacks')}
        description={t('settings.cosmetics.showPacksDescription')}
        checked={showPacks}
        onChange={setShowPacks}
      />
    </div>
  );
}

/** Everything you can wear on your profile: your uploads, packs from your rooms, and built-ins */
export function Cosmetics() {
  const client = getMatrixClientOrNull();
  return client && <CosmeticsPage client={client} />;
}
