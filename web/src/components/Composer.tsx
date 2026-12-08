import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from 'react';
import { api, errorText } from '../api.ts';
import { shrinkPhoto } from '../format.ts';
import { Icon } from '../icons.tsx';
import type { Model, Photo } from '../types.ts';
import { useToast } from './ui.tsx';

const MAX_PHOTOS = 4;
const QUICK = [
  { icon: 'calendar', label: "What's due?", text: "what's due soon?" },
  { icon: 'spark', label: 'Plan my day', text: 'help me plan my day' },
] as const;

/** Photo picking lives here so the drop zone and empty state can share it. */
export function usePhotos() {
  const toast = useToast();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [reading, setReading] = useState(0);
  const count = useRef(0);
  count.current = photos.length + reading;
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);

  const add = async (files: Iterable<File>) => {
    const images = [...files].filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) return toast('Only photos can be attached for now.');
    const room = Math.max(0, MAX_PHOTOS - count.current);
    if (images.length > room) toast(`${MAX_PHOTOS} photos per message, max.`);
    const accepted = images.slice(0, room);
    count.current += accepted.length;
    setReading((n) => n + accepted.length);
    for (const file of accepted) {
      try {
        const blob = await shrinkPhoto(file);
        setPhotos((list) => [...list, { id: null, blob, preview: URL.createObjectURL(blob) }]);
      } catch {
        toast("Couldn't read that photo. Try a JPEG or PNG.");
      } finally {
        setReading((n) => n - 1);
      }
    }
  };

  return {
    photos, reading, input, camera, add,
    pick: () => input.current?.click(),
    snap: () => camera.current?.click(),
    remove: (preview: string) => {
      URL.revokeObjectURL(preview);
      setPhotos((list) => list.filter((p) => p.preview !== preview));
    },
    /** Hands the photos to a message; the message owns their previews from here. */
    take: () => {
      setPhotos([]);
      return photos;
    },
  };
}

interface Props {
  tray: ReturnType<typeof usePhotos>;
  model: Model | null;
  busy: boolean;
  onSend: (text: string, photos: Photo[]) => void;
  onSwitchModel: () => void;
}

export function Composer({ tray, model, busy, onSend, onSwitchModel }: Props) {
  const toast = useToast();
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const blind = tray.photos.length > 0 && model !== null && !model.vision;
  const hasContent = text.trim().length > 0 || tray.photos.length > 0;
  const canSend = hasContent && !blind && tray.reading === 0;

  useLayoutEffect(() => {
    const el = box.current!;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  // On computers, typing can start right away. Phones would pop the keyboard.
  useEffect(() => {
    if (matchMedia('(pointer: fine)').matches) box.current?.focus();
  }, []);

  const submit = () => {
    if (!canSend) return;
    onSend(text.trim(), tray.take());
    setText('');
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const keyboard = matchMedia('(pointer: fine)').matches;
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && keyboard) {
      event.preventDefault();
      submit();
    }
  };

  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void tray.add(files);
  };

  const stop = () => api('POST', '/api/stop').catch((error) => toast(errorText(error)));
  const touch = matchMedia('(pointer: coarse)').matches;
  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    void tray.add(event.target.files ?? []);
    event.target.value = '';
  };

  return (
    <div className="composer">
      <div className="chips">
        {QUICK.map((chip) => (
          <button type="button" className="chip" key={chip.label} onClick={() => onSend(chip.text, [])}>
            <Icon name={chip.icon} size={16} />
            {chip.label}
          </button>
        ))}
      </div>

      {blind && (
        <div className="notice" role="alert">
          <Icon name="alert" size={18} />
          <span>{model.name} can't see photos.</span>
          <button type="button" className="pill" onClick={onSwitchModel}>Switch model</button>
        </div>
      )}

      {(tray.photos.length > 0 || tray.reading > 0) && (
        <ul className="tray" aria-label="Photos to send">
          {tray.photos.map((photo, index) => (
            <li key={photo.preview}>
              <img src={photo.preview} alt={`Photo ${index + 1}`} />
              <button type="button" aria-label={`Remove photo ${index + 1}`} onClick={() => tray.remove(photo.preview)}>
                <Icon name="close" size={13} />
              </button>
            </li>
          ))}
          {tray.reading > 0 && <li className="reading" role="status" aria-label="Preparing photo" />}
        </ul>
      )}

      <form
        className="input-row"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <input ref={tray.input} data-testid="photo-input" type="file" accept="image/*" multiple hidden onChange={picked} />
        <input ref={tray.camera} type="file" accept="image/*" capture="environment" hidden onChange={picked} />
        <button type="button" className="attach" aria-label="Add photos" title="Add photos" onClick={tray.pick}>
          <Icon name="plus" size={18} />
        </button>
        <textarea
          ref={box} rows={1} value={text} placeholder="Message Lyra..." aria-label="Message Lyra" maxLength={8000}
          onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste}
        />
        {busy && !hasContent ? (
          <button type="button" className="send" aria-label="Stop replying" title="Stop replying" onClick={stop}>
            <Icon name="stop" size={18} />
          </button>
        ) : touch && !hasContent ? (
          <button type="button" className="attach" aria-label="Take a photo" onClick={tray.snap}>
            <Icon name="camera" size={19} />
          </button>
        ) : (
          <button type="submit" className="send" aria-label="Send" title="Send" disabled={!canSend}>
            <Icon name="send" size={18} />
          </button>
        )}
      </form>
    </div>
  );
}
