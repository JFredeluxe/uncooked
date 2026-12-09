import { Button, Glass } from '@onlymoein/liquidglass';
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { api, errorText } from '../api.ts';
import { shrinkPhoto } from '../format.ts';
import { haptic } from '../haptics.ts';
import { useNow } from '../hooks.ts';
import { Icon, type IconName } from '../icons.tsx';
import type { Model, Photo } from '../types.ts';
import { DictationBar, useDictation } from './Dictation.tsx';
import { useToast } from './ui.tsx';

const MAX_PHOTOS = 4;

export interface Chip {
  icon: IconName;
  label: string;
  run: () => void;
}

/** Photo picking lives here so the home screen, drop zone and message box can share it. */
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

export type Tray = ReturnType<typeof usePhotos>;

/** The hidden file pickers. Kept outside any one screen so every screen can open them. */
export function PhotoInputs({ tray, onPicked }: { tray: Tray; onPicked: () => void }) {
  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (!files.length) return;
    onPicked();
    void tray.add(files);
  };
  return (
    <>
      <input ref={tray.input} data-testid="photo-input" type="file" accept="image/*" multiple hidden onChange={picked} />
      <input ref={tray.camera} type="file" accept="image/*" capture="environment" hidden onChange={picked} />
    </>
  );
}

interface Props {
  tray: Tray;
  model: Model | null;
  busy: boolean;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  chips: Chip[];
  onSend: (text: string, photos: Photo[]) => void;
  onSwitchModel: () => void;
}

export function Composer({ tray, model, busy, text, setText, chips, onSend, onSwitchModel }: Props) {
  const toast = useToast();
  const box = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation((heard) => setText((was) => (was.trim() ? `${was.trimEnd()} ${heard}` : heard)));
  const now = useNow(dictation.state === 'recording' ? 250 : 60_000);
  const blind = tray.photos.length > 0 && model !== null && !model.vision;
  const hasContent = text.trim().length > 0 || tray.photos.length > 0;
  const canSend = hasContent && !blind && tray.reading === 0;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text, dictation.state]);

  // On computers, typing can start right away. Phones would pop the keyboard.
  useEffect(() => {
    if (matchMedia('(pointer: fine)').matches) box.current?.focus();
  }, []);

  const submit = () => {
    if (!canSend) return;
    haptic('tap');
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

  return (
    <>
      {!hasContent && (
        <div className="chips">
          {chips.map((chip) => (
            <Button key={chip.label} size="small" icon={<Icon name={chip.icon} size={15} />} onClick={chip.run}>
              {chip.label}
            </Button>
          ))}
        </div>
      )}

      {blind && (
        <div className="notice solid" role="alert">
          <Icon name="alert" size={18} />
          <span>{model.name} can't see photos.</span>
          <button type="button" className="mini-button" onClick={onSwitchModel}>Switch model</button>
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

      <Glass className="input-bar">
        {dictation.state !== 'off' ? <DictationBar dictation={dictation} now={now} /> : (
          <form
            className="input-row"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <button type="button" className="round-button" aria-label="Add photos" title="Add photos" onClick={tray.pick}>
              <Icon name="plus" size={21} />
            </button>
            <textarea
              ref={box} rows={1} value={text} placeholder="Text Lyra" aria-label="Message Lyra" maxLength={8000}
              onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste}
            />
            {!hasContent && (
              <button type="button" className="round-button" aria-label="Record a voice note" title="Record a voice note" onClick={() => void dictation.start()}>
                <Icon name="mic" size={20} />
              </button>
            )}
            {busy && !hasContent ? (
              <button type="button" className="round-button filled" aria-label="Stop replying" title="Stop replying" onClick={stop}>
                <Icon name="stop" size={18} />
              </button>
            ) : touch && !hasContent ? (
              <button type="button" className="round-button" aria-label="Take a photo" onClick={tray.snap}>
                <Icon name="camera" size={20} />
              </button>
            ) : (
              <button type="submit" className="round-button filled" aria-label="Send" title="Send" disabled={!canSend}>
                <Icon name="send" size={19} />
              </button>
            )}
          </form>
        )}
      </Glass>
    </>
  );
}
