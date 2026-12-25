import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { CaretUpIcon, CheckIcon, MicrophoneIcon, SpeakerHighIcon } from '@phosphor-icons/react';
import type { DeviceKind, NoiseFilter } from '@/call/media';
import { Popover } from '@/app/components/Popover';
import { Tooltip } from '@/app/components/Tooltip';
import { callDevicesAtom, callSessionAtom, callVolumesAtom } from '@/app/store/atoms/call';
import { NOISE_FILTERS, noiseFilterAtom } from '@/app/store/atoms/settings';
import { VolumeSlider } from './VolumeSlider';
import * as css from './DeviceMenu.css';
import { CaretRightIcon } from '@/app/components/icons/directional';
import { isRtl } from '@/i18n/direction';

const HEADINGS: Record<DeviceKind, string> = {
  audioinput: 'call.inputDevice',
  audiooutput: 'call.outputDevice',
  videoinput: 'call.camera',
};

export function useSelectDevice() {
  const session = useAtomValue(callSessionAtom);
  const [saved, setSaved] = useAtom(callDevicesAtom);
  const select = useCallback(
    (kind: DeviceKind, deviceId: string) => {
      setSaved((prev) => ({ ...prev, [kind]: deviceId }));
      void session?.switchDevice(kind, deviceId);
    },
    [session, setSaved]
  );
  const current = useCallback(
    (kind: DeviceKind) => session?.getActiveDevice(kind) ?? saved[kind],
    [session, saved]
  );
  return { select, current };
}

export function useDevices(kinds: DeviceKind[], requestPermissions = true, reloadKey?: unknown) {
  const [devices, setDevices] = useState<Partial<Record<DeviceKind, MediaDeviceInfo[]>>>({});
  const kindsKey = kinds.join(',');
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void Promise.all(
        kindsKey.split(',').map(async (kind) => {
          try {
            return [
              kind,
              await (
                await import('@/call/media')
              ).listDevices(kind as DeviceKind, requestPermissions),
            ] as const;
          } catch {
            return [kind, []] as const;
          }
        })
      ).then((entries) => {
        if (!cancelled) setDevices(Object.fromEntries(entries));
      });
    };
    load();
    navigator.mediaDevices?.addEventListener('devicechange', load);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener('devicechange', load);
    };
  }, [kindsKey, requestPermissions, reloadKey]);
  return devices;
}

export function useCallVolume(kind: 'input' | 'output') {
  const session = useAtomValue(callSessionAtom);
  const [volumes, setVolumes] = useAtom(callVolumesAtom);
  const set = (value: number) => {
    setVolumes((prev) => ({ ...prev, [kind]: value }));
    if (kind === 'input') void session?.setInputVolume(value);
    else session?.setOutputVolume(value);
  };
  return [volumes[kind], set] as const;
}

function VolumeRow({ kind }: { kind: 'input' | 'output' }) {
  const { t } = useTranslation();
  const [volume, set] = useCallVolume(kind);
  const Icon = kind === 'input' ? MicrophoneIcon : SpeakerHighIcon;
  return (
    <div className={css.volumeRow}>
      <Icon size={16} className={css.volumeIcon} />
      <VolumeSlider
        value={volume}
        max={kind === 'input' ? 2 : 1}
        label={t(kind === 'input' ? 'call.inputVolume' : 'call.outputVolume')}
        onChange={set}
      />
    </div>
  );
}

const FLYOUT_EDGE = 8;
const PSEUDO_DEVICES = new Set(['default', 'communications']);

export function deviceChoices(all: MediaDeviceInfo[], active: string | undefined) {
  const list = all.filter((d) => !PSEUDO_DEVICES.has(d.deviceId));
  const current = active ?? 'default';
  const pseudo = all.find((d) => d.deviceId === current && PSEUDO_DEVICES.has(d.deviceId));
  const resolved = pseudo ? list.find((d) => d.groupId === pseudo.groupId)?.deviceId : current;
  const selected = list.some((d) => d.deviceId === resolved) ? resolved : list[0]?.deviceId;
  return { list, selected };
}

interface Choice {
  value: string;
  label: string;
}

export function ChoiceRow({
  heading,
  options,
  selected,
  open,
  onOpen,
  onLeave,
  onSelect,
}: {
  heading: string;
  options: Choice[];
  selected: string | undefined;
  open: boolean;
  onOpen: () => void;
  onLeave: () => void;
  onSelect: (value: string) => void;
}) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLButtonElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const currentName = options.find((o) => o.value === selected)?.label ?? t('call.noDevices');

  useLayoutEffect(() => {
    if (!open || !rowRef.current || !flyoutRef.current) {
      setPosition(null);
      return;
    }
    const row = rowRef.current.getBoundingClientRect();
    const { width, height } = flyoutRef.current.getBoundingClientRect();
    // The menu may be in the call's window of its own, which is another window
    const win = rowRef.current.ownerDocument.defaultView ?? window;
    // The flyout opens on the reading end side and falls back to the other side if it won't fit
    const after = row.right + 4;
    const before = row.left - width - 4;
    const fitsAfter = after + width + FLYOUT_EDGE <= win.innerWidth;
    const fitsBefore = before >= FLYOUT_EDGE;
    const left = isRtl()
      ? fitsBefore
        ? before
        : Math.min(after, win.innerWidth - width - FLYOUT_EDGE)
      : fitsAfter
        ? after
        : Math.max(FLYOUT_EDGE, before);
    const top = Math.max(
      FLYOUT_EDGE,
      Math.min(row.top - 6, win.innerHeight - height - FLYOUT_EDGE)
    );
    setPosition({ left, top });
  }, [open, options.length]);

  return (
    <div className={css.rowWrap} onMouseEnter={onOpen} onMouseLeave={onLeave}>
      <button
        ref={rowRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={open ? `${css.item} ${css.itemOpen}` : css.item}
        disabled={options.length === 0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === (isRtl() ? 'ArrowLeft' : 'ArrowRight')) onOpen();
        }}
      >
        <span className={css.rowText}>
          <span className={css.itemLabel}>{heading}</span>
          <span className={css.rowCurrent}>{currentName}</span>
        </span>
        <CaretRightIcon size={14} weight="bold" className={css.rowArrow} />
      </button>
      {open && options.length > 0 && (
        <div
          ref={flyoutRef}
          className={css.flyout}
          role="menu"
          aria-label={heading}
          style={position ?? { visibility: 'hidden' }}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={option.value === selected}
              className={css.item}
              onClick={() => onSelect(option.value)}
            >
              <span className={css.itemLabel}>{option.label}</span>
              {option.value === selected ? (
                <CheckIcon size={16} weight="bold" className={css.check} />
              ) : (
                <span className={css.checkSpacer} />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Which row's flyout is open: one at a time, closing a moment after the pointer leaves it */
export function useFlyout() {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);
  return (key: string) => ({
    open: openKey === key,
    onOpen: () => {
      cancelClose();
      setOpenKey(key);
    },
    onLeave: () => {
      cancelClose();
      closeTimer.current = setTimeout(() => setOpenKey((k) => (k === key ? null : k)), 200);
    },
  });
}

type FlyoutProps = ReturnType<ReturnType<typeof useFlyout>>;

function NoiseFilterRow({ flyout }: { flyout: FlyoutProps }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useAtom(noiseFilterAtom);
  return (
    <ChoiceRow
      heading={t('settings.voiceVideo.noiseFilter.title')}
      options={NOISE_FILTERS.map((value) => ({
        value,
        label: t(`settings.voiceVideo.noiseFilter.${value}`),
      }))}
      selected={filter}
      {...flyout}
      onSelect={(value) => setFilter(value as NoiseFilter)}
    />
  );
}

function DeviceList({ kinds, onDone }: { kinds: DeviceKind[]; onDone: () => void }) {
  const { t } = useTranslation();
  const devices = useDevices(kinds);
  const { select, current } = useSelectDevice();
  const flyout = useFlyout();

  return (
    <div className={css.menu}>
      {kinds.map((kind, index) => {
        const { list, selected } = deviceChoices(devices[kind] ?? [], current(kind));
        const showRow = !(kind === 'audiooutput' && list.length === 0);
        return (
          <Fragment key={kind}>
            {index > 0 && <div className={css.divider} role="separator" />}
            {showRow && (
              <ChoiceRow
                heading={t(HEADINGS[kind])}
                options={list.map((device, i) => ({
                  value: device.deviceId,
                  label: device.label || `${t(HEADINGS[kind])} ${i + 1}`,
                }))}
                selected={selected}
                {...flyout(kind)}
                onSelect={(deviceId) => {
                  select(kind, deviceId);
                  onDone();
                }}
              />
            )}
            {kind === 'audioinput' && (
              <>
                <VolumeRow kind="input" />
                <NoiseFilterRow flyout={flyout('noiseFilter')} />
              </>
            )}
            {kind === 'audiooutput' && <VolumeRow kind="output" />}
          </Fragment>
        );
      })}
    </div>
  );
}

export function DeviceControl({
  kinds,
  ...props
}: Omit<React.ComponentProps<typeof SplitControl>, 'menu'> & { kinds: DeviceKind[] }) {
  return <SplitControl {...props} menu={(close) => <DeviceList kinds={kinds} onDone={close} />} />;
}

/** A button with a caret beside it that opens a menu */
export function SplitControl({
  menu,
  label,
  variant,
  children,
}: {
  menu: (close: () => void) => React.ReactNode;
  label: string;
  variant: 'bar' | 'panel';
  children: React.ReactElement;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <span ref={ref} className={open ? `${css.split} ${css.splitOpen}` : css.split}>
      {children}
      <Tooltip content={label}>
        <button
          type="button"
          className={css.caret[variant]}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <CaretUpIcon size={variant === 'bar' ? 12 : 10} weight="bold" />
        </button>
      </Tooltip>
      <Popover open={open} onClose={close} anchorRef={ref} placement="top-start" role="menu" dense>
        {open && menu(close)}
      </Popover>
    </span>
  );
}
