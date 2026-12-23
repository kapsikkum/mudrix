import { useCallback } from 'react';
import { useSetAtom } from 'jotai';
import { imageCropAtom, type ImageCropShape } from '@/app/store/atoms';

/**
 * Lets the user pan and zoom a picked image into a square before it is uploaded as an avatar.
 * Resolves with the cropped file, or null when the dialog is cancelled. GIFs pass through as is.
 */
export function useCropImage() {
  const setCrop = useSetAtom(imageCropAtom);
  return useCallback(
    async (file: File, shape: ImageCropShape = 'circle'): Promise<File | null> => {
      // Cropping would flatten an animation
      if (file.type === 'image/gif') return file;
      const src = URL.createObjectURL(file);
      try {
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
