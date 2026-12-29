import { Fragment, useRef } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { UploadSimpleIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { showCosmeticPacksAtom } from '@/app/store/atoms';
import { Button } from '@/app/components/Button';
import { ToggleRow } from '@/app/components/Toggle';
import { COSMETIC_FILE_ACCEPT, useCosmeticUploads } from '@/app/hooks/useCosmeticUploads';
import { useExtendedProfileSupport } from '@/app/hooks/useExtendedProfile';
import { COSMETIC_KINDS, type CosmeticKind } from '@/util/cosmeticPacks';
import { FavoritePacks } from '../emojis/FavoritePacks';
import * as panelCss from '@/app/components/Settings/Settings.css';
import { MyUploads } from './MyUploads';
import * as css from './MyUploads.css';

const UPLOAD_KEYS: Record<CosmeticKind, string> = {
  decoration: 'profile.decoration.uploadDecoration',
  effect: 'profile.effect.uploadEffectOrBorder',
  nameplate: 'profile.nameplate.upload',
  profile_frame: 'profile.frame.upload',
};

function KindSection({ client, kind }: { client: MudrixClient; kind: CosmeticKind }) {
  const { t } = useTranslation();
  const actions = useCosmeticUploads(client, kind);
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className={panelCss.section}>
      <div className={css.header}>
        <h3 className={panelCss.sectionTitle} style={{ margin: 0 }}>
          {t(`settings.cosmetics.kindPlural.${kind}`)}
        </h3>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={COSMETIC_FILE_ACCEPT}
          className={panelCss.hiddenInput}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void actions.upload(files);
          }}
        />
        <Button
          variant="secondary"
          size="sm"
          loading={actions.uploading}
          onClick={() => fileRef.current?.click()}
        >
          <UploadSimpleIcon size={14} />
          {t(UPLOAD_KEYS[kind])}
        </Button>
      </div>
      <div className={css.group}>
        <h4 className={css.groupTitle}>{t('profile.cosmetics.myUploads')}</h4>
        <MyUploads client={client} kind={kind} actions={actions} />
      </div>
      <div className={css.group}>
        <FavoritePacks
          client={client}
          kind={kind}
          title={t('settings.cosmetics.packs')}
          note={null}
          empty={t('settings.cosmetics.empty')}
          nested
        />
      </div>
    </div>
  );
}

/** Your own cosmetics, and the packs you have picked from your rooms and spaces */
export function Cosmetics() {
  const { t } = useTranslation();
  const client = getMatrixClientOrNull();
  const { supported, loading } = useExtendedProfileSupport(client);
  // Packs can be switched off (the owner wants that option kept); picking them stays available, so
  // a saved selection survives a round trip through the switch.
  const [showPacks, setShowPacks] = useAtom(showCosmeticPacksAtom);
  if (!client) return null;

  return (
    <div>
      <h2 className={panelCss.panelTitle}>{t('settings.cosmetics.title')}</h2>
      <p className={panelCss.settingNote} style={{ marginBottom: 16 }}>
        {t('settings.cosmetics.note')}
      </p>
      {!supported && !loading && (
        <p className={panelCss.settingNote} style={{ marginBottom: 16 }}>
          {t('settings.account.extendedProfileUnsupported')}
        </p>
      )}

      <ToggleRow
        label={t('settings.cosmetics.showPacks')}
        description={t('settings.cosmetics.showPacksDescription')}
        checked={showPacks}
        onChange={setShowPacks}
      />

      {!showPacks && (
        <p className={panelCss.settingNote} style={{ marginTop: 12 }}>
          {t('settings.cosmetics.packsOff')}
        </p>
      )}

      {COSMETIC_KINDS.map((kind) => (
        <Fragment key={kind}>
          <div className={panelCss.divider} />
          <KindSection client={client} kind={kind} />
        </Fragment>
      ))}
    </div>
  );
}
