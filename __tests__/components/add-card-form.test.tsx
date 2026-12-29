import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AddCardForm } from '@/app/(admin)/admin/components/add-card-form';

const { refresh, onClose } = vi.hoisted(() => ({ refresh: vi.fn(), onClose: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/lib/downscale-image', () => ({
  downscaleToDataUrl: vi.fn(async () => ({ dataUrl: 'data:image/jpeg;base64,AAAA', scale: 0.5 })),
}));
vi.mock('@/app/(admin)/admin/components/image-crop-modal', () => ({
  ImageCropModal: ({ onSave }: { onSave: (r: object) => void }) => (
    <button onClick={() => onSave({ x: 10, y: 20, width: 100, height: 200 })}>Save crop</button>
  ),
}));

function mockFetch(status: number, json: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => json });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function pickPhoto(name = 'La Janet.jpg') {
  fireEvent.change(screen.getByLabelText('Photo'), {
    target: { files: [new File(['x'], name, { type: 'image/jpeg' })] },
  });
  await screen.findByRole('button', { name: `Crop ${name}` });
}

const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add' }));

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
  globalThis.URL.revokeObjectURL = vi.fn();
  render(<AddCardForm boardId="b1" onClose={onClose} />);
});

describe('AddCardForm', () => {
  it('defaults to the bulk form’s choices: keep photo, filename label', async () => {
    const fetchMock = mockFetch(201, { card: { number: 5, status: 'completed' } });
    await pickPhoto();
    add();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(refresh).toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/boards/b1/cards');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      label: 'La Janet',
      skipLabeling: true,
      skipIllustration: true,
    });
  });

  it('sends AI drawing, AI label and the crop when chosen', async () => {
    const fetchMock = mockFetch(201, { card: { number: 5, status: 'processing' } });
    await pickPhoto();
    fireEvent.click(screen.getByRole('checkbox', { name: /re-illustrate/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /filename as label/i }));
    fireEvent.click(screen.getByRole('button', { name: /^crop/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save crop' }));
    add();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      label: '',
      originalFilename: 'La Janet.jpg',
      skipLabeling: false,
      skipIllustration: false,
      cropData: { x: 5, y: 10, width: 50, height: 100 },
    });
  });

  it('asks for a photo when there is none', () => {
    add();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a photo');
  });

  it('stays open and shows why the server refused', async () => {
    mockFetch(403, { error: 'Card limit reached', message: 'Maximum of 54 cards allowed' });
    await pickPhoto();
    add();
    expect(await screen.findByRole('alert')).toHaveTextContent('Maximum of 54 cards allowed');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
  });
});
