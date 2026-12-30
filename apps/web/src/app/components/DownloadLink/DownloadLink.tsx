import { useDownloads } from '@/app/features/downloads/useDownloads';

interface Props extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'download' | 'href'> {
  href: string;
  filename: string;
}

/**
 * A download link that also works in the desktop shell, where webview `<a download>` does
 * nothing: there, when the shell can save files, the file goes to the Downloads folder and the
 * download list says so. Everywhere else it is a plain download link.
 */
export function DownloadLink({ href, filename, onClick, children, ...rest }: Props) {
  const { saveFile } = useDownloads();

  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || !window.desktopAPI?.saveDownload) return;
    e.preventDefault();
    void saveFile(() => fetch(href).then((res) => res.blob()), filename);
  };

  return (
    <a {...rest} href={href} download={filename} onClick={handleClick}>
      {children}
    </a>
  );
}
