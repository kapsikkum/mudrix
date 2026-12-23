import { useCallback, useEffect, useRef, useState } from 'react';
import { droppedFiles, hasDraggedFiles } from '@/util/fileDrop';

/**
 * A drop zone for files dragged in from the desktop: `dropProps` go on the zone's element,
 * `isDragging` drives its hint. Only files count: dragging text, a link or a row of the room
 * list in from elsewhere is not a drop the zone takes.
 */
export function useFileDrop(onFiles: (files: File[]) => void) {
  const [isDragging, setIsDragging] = useState(false);
  const depthRef = useRef(0);

  /** For drags the page never sees as DOM events (the Linux desktop shell's own drop handler). */
  const setDragging = useCallback((dragging: boolean) => {
    if (!dragging) depthRef.current = 0;
    setIsDragging(dragging);
  }, []);

  const onDragEnter = useCallback((e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (++depthRef.current === 1) setIsDragging(true);
  }, []);
  const onDragLeave = useCallback((e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    depthRef.current = Math.max(depthRef.current - 1, 0);
    if (depthRef.current === 0) setIsDragging(false);
  }, []);
  const onDragOver = useCallback((e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    // Without this the webview refuses the drop and follows the file instead.
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);
  const onDrop = useCallback(
    (e: React.DragEvent) => {
      if (!hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      depthRef.current = 0;
      setIsDragging(false);
      const files = droppedFiles(e.dataTransfer);
      if (files.length > 0) onFiles(files);
    },
    [onFiles]
  );

  // A drag that is dropped outside the zone, or ends outside the window, never sends the
  // `dragleave` that would take the hint away: clear it on the window's own end of the drag.
  useEffect(() => {
    const reset = () => {
      depthRef.current = 0;
      setIsDragging(false);
    };
    window.addEventListener('drop', reset);
    window.addEventListener('dragend', reset);
    return () => {
      window.removeEventListener('drop', reset);
      window.removeEventListener('dragend', reset);
    };
  }, []);

  return { isDragging, setDragging, dropProps: { onDragEnter, onDragLeave, onDragOver, onDrop } };
}
