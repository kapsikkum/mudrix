import { useEffect, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { motionReduced } from '@/app/util/elastic';
import { useTranslation } from 'react-i18next';
import { zIndex } from '@/theme/zIndex';
import { useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Dialog } from '@/app/components/Dialog/Dialog';
import { XIcon, SpinnerGapIcon } from '@phosphor-icons/react';
import { logout } from '@/client/initMatrix';
import {
  mobileYouOpenAtom,
  settingsHighlightAtom,
  settingsOpenAtom,
  settingsPageAtom,
  userProfileAtom,
} from '@/app/store/atoms';
import type { SettingsPage } from '@/app/store/atoms';
import {
  Avatar,
  MatrixId,
  DisplayName,
  ChangePassword,
  EmailSettings,
  ExtendedProfile,
  DeactivateAccount,
} from './account';
import { useAccountManagement } from '@/app/hooks/useAccountManagement';
import { StatusSettings } from './account/Status';
import { AccountSwitcher } from './AccountSwitcher';
import { Appearance } from './appearance';
import { Accessibility } from './accessibility';
import { Privacy } from './privacy';
import { Language } from './language';
import { Notifications } from './notifications';
import { VoiceVideo } from './voiceVideo';
import { EmojisStickers } from './emojis';
import { Cosmetics } from './cosmetics';
import { Media } from './media';
import { Integrations } from './integrations';
import { Keybinds } from './keybinds';
import { Activity } from './activity';
import { DeveloperOptions } from './developer';
import { Sessions } from './sessions';
import { Encryption } from './encryption';
import { About } from './about';
import { SoundboardSettings } from './soundboard/SoundboardSettings';
import { Personas } from './personas';
import { DesktopSettings } from './desktop/DesktopSettings';
import { Permissions } from './permissions/Permissions';
import { useKeyboardHints } from '@/app/hooks/useKeyboardHints';
import { NarrowSettingsList, NarrowSettingsPage } from '@/app/components/Settings/NarrowSettings';
import { SettingsAsideContext } from '@/app/components/Settings/SettingsAside';
import { useSubSections, type SubSection } from './useSubSections';
import { useHighlightSetting } from '@/app/components/Settings/SettingsSearch';
import { useSettingsNav } from './useSettingsNav';
import * as css from './Settings.css';
import { ArrowSquareOutIcon, SignOutIcon } from '@/app/components/icons/directional';

function AccountPage() {
  const { t } = useTranslation();
  const { canChangePassword, canChangeThreePids, accountManagementUrl, loading } =
    useAccountManagement();
  const profileExtras = (
    <div className={css.section}>
      <ExtendedProfile />
    </div>
  );
  const statusSection = (
    <>
      <div className={css.divider} />
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('status.title')}</h3>
        <StatusSettings />
      </div>
    </>
  );

  if (accountManagementUrl) {
    return (
      <div>
        <h2 className={css.panelTitle}>{t('settings.account.title')}</h2>
        <div className={css.section}>
          <h3 className={css.sectionTitle}>{t('settings.account.profileTitle')}</h3>
          <div className={css.avatarRow}>
            <div className={css.profileFields}>
              <DisplayName />
              <MatrixId />
            </div>
            <Avatar />
          </div>
        </div>
        <div className={css.divider} />
        {profileExtras}
        {statusSection}
        <div className={css.divider} />
        <div className={css.section}>
          <p className={css.settingNote}>{t('settings.account.externalManagement')}</p>
          <a
            href={accountManagementUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={css.externalLink}
          >
            {t('settings.account.manageAccount')}
            <ArrowSquareOutIcon size={14} aria-hidden />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h2 className={css.panelTitle}>{t('settings.account.title')}</h2>
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.account.profileTitle')}</h3>
        <div className={css.avatarRow}>
          <div className={css.profileFields}>
            <DisplayName />
            <MatrixId />
          </div>
          <Avatar />
        </div>
      </div>
      {profileExtras}
      {statusSection}
      {loading ? (
        <div className={css.actions}>
          <SpinnerGapIcon size={20} className="icon-spin" />
        </div>
      ) : (
        <>
          {canChangePassword && (
            <>
              <div className={css.divider} />
              <div className={css.section}>
                <h3 className={css.sectionTitle}>{t('settings.account.changePasswordTitle')}</h3>
                <ChangePassword />
              </div>
            </>
          )}
          {canChangeThreePids && (
            <>
              <div className={css.divider} />
              <div className={css.section}>
                <h3 className={css.sectionTitle}>{t('settings.account.emailTitle')}</h3>
                <EmailSettings />
              </div>
            </>
          )}
          <div className={css.divider} />
          <div className={css.section}>
            <h3 className={css.sectionTitle}>{t('settings.account.deactivateAccount')}</h3>
            <DeactivateAccount />
          </div>
        </>
      )}
    </div>
  );
}

function PageContent({ page }: { page: SettingsPage }) {
  switch (page) {
    case 'account':
      return <AccountPage />;
    case 'appearance':
      return <Appearance />;
    case 'accessibility':
      return <Accessibility />;
    case 'privacy':
      return <Privacy />;
    case 'language':
      return <Language />;
    case 'notifications':
      return <Notifications />;
    case 'voice':
    case 'voice-video':
      return <VoiceVideo />;
    case 'soundboard':
      return <SoundboardSettings />;
    case 'personas':
      return <Personas />;
    case 'emojis-stickers':
      return <EmojisStickers />;
    case 'cosmetics':
      return <Cosmetics />;
    case 'integrations':
      return <Integrations />;
    case 'media':
      return <Media />;
    case 'activity':
      return <Activity />;
    case 'keybinds':
      return <Keybinds />;
    case 'developer':
      return <DeveloperOptions />;
    case 'sessions':
      return <Sessions />;
    case 'desktop':
      return <DesktopSettings />;
    case 'permissions':
      return <Permissions />;
    case 'encryption':
      return <Encryption />;
    case 'about':
      return <About />;
  }
}

/** The sections of the open page under its sidebar entry; it opens out when it first appears. */
function NavSubList({
  sections,
  activeId,
  onPick,
}: {
  sections: SubSection[];
  activeId: number | null;
  onPick: (id: number) => void;
}) {
  // Mounted closed, opened on the next frame, so the height has something to grow from.
  const [open, setOpen] = useState(motionReduced);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className={open ? css.navSubWrapOpen : css.navSubWrap}>
      <div className={css.navSubClip}>
        <div className={css.navSub}>
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className={section.id === activeId ? css.navSubItemActive : css.navSubItem}
              onClick={() => onPick(section.id)}
            >
              {section.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Settings() {
  const { t } = useTranslation();
  const [open, setOpen] = useAtom(settingsOpenAtom);
  const setProfile = useSetAtom(userProfileAtom);
  const youTabOpen = useAtomValue(mobileYouOpenAtom);
  const [targetPage, setTargetPage] = useAtom(settingsPageAtom);
  const [activePage, setActivePage] = useState<SettingsPage>('account');
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const [asideEl, setAsideEl] = useState<HTMLDivElement | null>(null);
  // Settings is the page the person asked for; never leave a profile card on top of it.
  useEffect(() => {
    if (open) setProfile(null);
  }, [open, setProfile]);
  const keyboardHints = useKeyboardHints();
  const [isNarrow, setIsNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)');
    setIsNarrow(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsNarrow(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  const targetPageRef = useRef(targetPage);
  targetPageRef.current = targetPage;

  const NAV = useSettingsNav();
  const subs = useSubSections(scrollerEl, activePage);
  const [highlight, setHighlight] = useAtom(settingsHighlightAtom);
  const pageRef = useRef<HTMLDivElement>(null);
  const clearHighlight = useCallback(() => setHighlight(null), [setHighlight]);
  useHighlightSetting(pageRef, open ? highlight : null, clearHighlight);

  const close = useCallback(() => setOpen(false), [setOpen]);
  const navigate = useNavigate();
  const addAccount = () => {
    close();
    navigate('/welcome?add=1');
  };
  const shownPage = !keyboardHints && activePage === 'keybinds' ? 'account' : activePage;
  // `voice` is the old page key that Notifications and the soundboard still open; it shows the
  // same page as `voice-video`, so the sidebar highlights (and titles) the surviving entry.
  const navPage = shownPage === 'voice' ? 'voice-video' : shownPage;
  const [narrowView, setNarrowView] = useState<'list' | 'page'>('list');
  const backToList = useCallback(() => setNarrowView('list'), []);
  const openPage = (page: SettingsPage) => {
    setActivePage(page);
    setNarrowView('page');
  };
  const page = (
    <div ref={pageRef}>
      <SettingsAsideContext value={asideEl}>
        <PageContent page={shownPage} />
      </SettingsAsideContext>
    </div>
  );

  // Reset to profile each time the modal opens (unless a target page was set)
  useLayoutEffect(() => {
    if (open && !targetPageRef.current) {
      setActivePage('account');
      setNarrowView('list');
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !targetPage) return;
    setActivePage(targetPage);
    setNarrowView('page');
    setTargetPage(null);
  }, [open, targetPage, setTargetPage]);

  const pageOnly = isNarrow && youTabOpen;
  const showPage = isNarrow && (pageOnly || narrowView === 'page');

  return (
    <Dialog
      open={open}
      onClose={showPage && !pageOnly ? backToList : close}
      swipeBack={pageOnly}
      size="xl"
      zIndex={zIndex.modal}
      maxWidth="900px"
      height="640px"
      surface="primary"
      fullscreenOnMobile
      bodyClassName={isNarrow ? `${css.dialogBody} ${css.dialogBodyColumn}` : css.dialogBody}
      ariaLabel={t('settings.title')}
      aside={<div ref={setAsideEl} className={css.aside} />}
    >
      {isNarrow ? (
        showPage ? (
          <NarrowSettingsPage
            title={NAV.find((item) => item.key === navPage)?.label ?? ''}
            onBack={pageOnly ? close : backToList}
          >
            {page}
          </NarrowSettingsPage>
        ) : (
          <NarrowSettingsList
            title={t('settings.title')}
            items={NAV}
            onSelect={openPage}
            onClose={close}
            footer={
              <div className={css.navListFooter}>
                <AccountSwitcher onAddAccount={addAccount} />
              </div>
            }
          />
        )
      ) : (
        <>
          <nav className={css.nav}>
            <span className={css.navLabel}>{t('settings.title')}</span>
            {NAV.map((item) => {
              const isActive = navPage === item.key;
              return (
                <div key={item.key}>
                  {item.dividerBefore && <div className={css.navDivider} />}
                  <button
                    type="button"
                    className={isActive ? css.navItemActive : css.navItem}
                    onClick={() => setActivePage(item.key)}
                  >
                    <item.Icon size={16} weight={isActive ? 'fill' : 'regular'} />
                    <span>{item.label}</span>
                    {item.beta && <span className={css.navBadge}>{t('common.beta')}</span>}
                  </button>
                  {isActive && subs.sections.length > 1 && (
                    <NavSubList
                      sections={subs.sections}
                      activeId={subs.activeId}
                      onPick={subs.scrollTo}
                    />
                  )}
                </div>
              );
            })}
            <div className={css.navFooter}>
              <AccountSwitcher onAddAccount={addAccount} />
              <button
                type="button"
                className={css.navLogout}
                onClick={() => void logout()}
                aria-label={t('settings.account.logout')}
              >
                <SignOutIcon size={16} />
                <span>{t('settings.account.logout')}</span>
              </button>
            </div>
          </nav>

          <div className={css.content}>
            <button
              type="button"
              className={css.closeBtn}
              onClick={close}
              aria-label={t('common.close')}
            >
              <XIcon size={18} />
            </button>
            <div className={css.scroller} ref={setScrollerEl}>
              {page}
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}
