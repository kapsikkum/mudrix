import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { FormattedTopic } from '@/app/features/timeline/FormattedTopic';
import * as fieldCss from '@/app/components/Field/Field.css';
import * as inputCss from '@/app/components/Input/Input.css';
import * as css from './TopicEditor.css';

interface TopicEditorProps {
  client: MatrixClient;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

/** The topic field of room and space settings: Markdown source with a formatted preview tab. */
export function TopicEditor({ client, value, onChange, disabled }: TopicEditorProps) {
  const { t } = useTranslation();
  const id = useId();
  const [preview, setPreview] = useState(false);
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    if (!preview) return;
    let cancelled = false;
    client
      .markdownToHtml(value)
      .then((result) => {
        if (!cancelled) setHtml(result);
      })
      .catch(() => {
        if (!cancelled) setHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [client, value, preview]);

  return (
    <div className={fieldCss.field}>
      <div className={css.header}>
        <label className={fieldCss.label} htmlFor={id}>
          {t('room.topic')}
        </label>
        <div className={css.tabs} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={!preview}
            className={preview ? css.tab : css.tabActive}
            onClick={() => setPreview(false)}
          >
            {t('common.edit')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={preview}
            className={preview ? css.tabActive : css.tab}
            onClick={() => setPreview(true)}
          >
            {t('room.topicPreview')}
          </button>
        </div>
      </div>
      {preview ? (
        value.trim() ? (
          <FormattedTopic
            id={id}
            client={client}
            topic={value}
            html={html}
            className={css.preview}
          />
        ) : (
          <div id={id} className={`${css.preview} ${css.previewEmpty}`}>
            {t('room.topicPlaceholder')}
          </div>
        )
      ) : (
        <textarea
          id={id}
          className={inputCss.textarea}
          placeholder={t('room.topicPlaceholder')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          rows={3}
        />
      )}
    </div>
  );
}
