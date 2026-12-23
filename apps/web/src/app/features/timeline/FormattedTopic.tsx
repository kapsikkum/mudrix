import { useMemo } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { renderTextContent } from './message/textContent';
import * as css from './Timeline.css';

interface FormattedTopicProps {
  client: MatrixClient;
  topic: string;
  /** The topic's HTML form (from `RoomDetails.topicHtml`); plain text is shown without it. */
  html: string | null | undefined;
  className?: string;
  id?: string;
}

/** A room topic drawn like message text: formatted when it has HTML, linkified otherwise. */
export function FormattedTopic({ client, topic, html, className, id }: FormattedTopicProps) {
  const rendered = useMemo(() => {
    const content = html
      ? { body: topic, format: 'org.matrix.custom.html', formatted_body: html }
      : { body: topic };
    return renderTextContent(content, client.userId() ?? '');
  }, [html, topic, client]);
  return (
    <div
      id={id}
      dir="auto"
      className={className ? `${css.formattedTopic} ${className}` : css.formattedTopic}
      dangerouslySetInnerHTML={{ __html: rendered }}
    />
  );
}
