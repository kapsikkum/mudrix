import { useCallback } from 'react';
import { useSetAtom } from 'jotai';
import { imageCropAtom, type ImageCropShape } from '@/app/store/atoms';

/** Whether the browser can draw the picture; a HEIC photo or an SVG without a size can't be cropped */
function canDraw(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth > 0 && image.naturalHeight > 0);
    image.onerror = () => resolve(false);
    image.src = src;
  });
}

/**
 * Lets the user pan and zoom a picked image into a square before it is uploaded as an avatar.
 * Resolves with the cropped file, or null when the dialog is cancelled. GIFs and pictures the
 * browser can't draw pass through as is.
 */
export function useCropImage() {
  const setCrop = useSetAtom(imageCropAtom);
  return useCallback(
    async (file: File, shape: ImageCropShape = 'circle'): Promise<File | null> => {
      // Cropping would flatten an animation
      if (file.type === 'image/gif') return file;
      const src = URL.createObjectURL(file);
      try {
        if (!(await canDraw(src))) return file;
        const blob = await new Promise<Blob | null>((resolve) => {
          setCrop({ open: true, src, shape, type: file.type, resolve });
        });
        if (!blob) return null;
        const name =
          file.name.replace(/\.[^.]+$/, '') + (blob.type === 'image/png' ? '.png' : '.jpg');
        return new File([blob], name, { type: blob.type });
      } finally {
        URL.revokeObjectURL(src);
      }
    },
    [setCrop]
  );
}
