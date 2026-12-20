import { toFile } from 'openai';
import { fetchBlob } from '@/lib/blob';
import { normalizeImageForOpenAI } from '@/lib/image-normalize';
import { buildIllustrationEditPrompt } from '@/lib/illustration-prompt';

/**
 * images.edit inputs for changing a finished illustration instead of redrawing
 * it: the drawing first, then the (already cropped) photo as reference.
 */
export async function illustrationEditInput(
  illustrationUrl: string,
  photo: Buffer,
  instructions: string
) {
  const { buffer } = await fetchBlob(illustrationUrl);
  const [drawing, reference] = await Promise.all([
    normalizeImageForOpenAI(buffer),
    normalizeImageForOpenAI(photo),
  ]);
  return {
    image: [
      await toFile(drawing, 'illustration.png', { type: 'image/png' }),
      await toFile(reference, 'photo.png', { type: 'image/png' }),
    ],
    prompt: buildIllustrationEditPrompt(instructions, { hasPhoto: true }),
  };
}
