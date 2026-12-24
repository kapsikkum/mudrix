import { useEffect, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/app/components/Modal/Modal';
import { Button } from '@/app/components/Button/Button';
import { Input } from '@/app/components/Input/Input';
import {
  QUEUE_LIMIT,
  parseYouTubeLink,
  watchActionsAtom,
  watchDialogOpenAtom,
  watchQueueOpenAtom,
  watchingVideoIdAtom,
  youtubeConsentAtom,
} from './watchTogether';
import { fetchPlaylistIds } from './youtube';
import * as css from './WatchTogether.css';

export function WatchTogetherDialog() {
  const { t } = useTranslation();
  const [open, setOpen] = useAtom(watchDialogOpenAtom);
  const setQueueOpen = useSetAtom(watchQueueOpenAtom);
  const actions = useAtomValue(watchActionsAtom);
  const setWatching = useSetAtom(watchingVideoIdAtom);
  const setConsent = useSetAtom(youtubeConsentAtom);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLink('');
    setError(undefined);
    setLoading(false);
  }, [open]);

  const close = () => setOpen(false);
  const begin = (videoIds: string[]) => {
    const [first] = videoIds;
    if (!first) return;
    setWatching(first);
    actions?.start(videoIds.slice(0, QUEUE_LIMIT + 1));
    // A playlist shows its queue
    if (videoIds.length > 1) setQueueOpen(true);
    close();
  };

  const start = async () => {
    if (loading) return;
    const parsed = parseYouTubeLink(link);
    if (!parsed) {
      setError(t('call.watchTogether.invalidLink'));
      return;
    }
    // Starting is agreeing to load YouTube, which reading a playlist already does
    setConsent(true);
    if (!parsed.listId) {
      if (parsed.videoId) begin([parsed.videoId]);
      return;
    }
    setLoading(true);
    try {
      const ids = await fetchPlaylistIds(parsed.listId);
      // A link to a video in a playlist starts there, and the videos before it come last
      const from = parsed.videoId ? ids.indexOf(parsed.videoId) : -1;
      begin(from > 0 ? [...ids.slice(from), ...ids.slice(0, from)] : ids);
    } catch {
      if (parsed.videoId) begin([parsed.videoId]);
      else setError(t('call.watchTogether.queue.playlistFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={open && !!actions}
      onClose={close}
      title={t('call.watchTogether.title')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={() => void start()}
            disabled={!link.trim()}
            loading={loading}
          >
            {t('call.watchTogether.start')}
          </Button>
        </>
      }
    >
      <div className={css.dialogBody}>
        <Input
          label={t('call.watchTogether.linkLabel')}
          placeholder="https://www.youtube.com/watch?v=..."
          value={link}
          onChange={(e) => {
            setLink(e.target.value);
            setError(undefined);
          }}
          onKeyDown={(e) => e.key === 'Enter' && void start()}
          error={error}
          data-dialog-autofocus
        />
        <p className={css.dialogNote}>{t('call.watchTogether.privacyNote')}</p>
      </div>
    </Modal>
  );
}
