import { TabBar } from '@onlymoein/liquidglass';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { android } from './android.ts';
import { api, errorText } from './api.ts';
import { unlockAudio } from './call/audio.ts';
import { CallScreen } from './call/CallScreen.tsx';
import { IncomingCall } from './call/IncomingCall.tsx';
import { useCalls } from './call/useCalls.ts';
import { PhotoInputs, usePhotos } from './components/Composer.tsx';
import { FocusScreen, LockInSheet } from './components/Focus.tsx';
import { ModelPicker } from './components/ModelPicker.tsx';
import { Palette, typingIn, type Command } from './components/Palette.tsx';
import { OfflineNotice } from './components/OfflineNotice.tsx';
import { Pairing, takeLinkCode } from './components/Pairing.tsx';
import { LogosContext, LyraMark, Modal, Sky, ToastProvider, useToast } from './components/ui.tsx';
import { cookedMeter } from '../../server/src/cooked.ts';
import { visibleIn } from '../../server/src/spaces.ts';
import { sortTasks, timeZone } from './format.ts';
import { startScreen, useMedia, useNow } from './hooks.ts';
import { Icon } from './icons.tsx';
import { useLaunch } from './launch.ts';
import { Chat } from './screens/Chat.tsx';
import { List } from './screens/List.tsx';
import { School } from './screens/School.tsx';
import { Today, type Ask } from './screens/Today.tsx';
import { You, type YouTab } from './screens/You.tsx';
import type { Call } from './types.ts';
import { useLyra, type Lyra } from './useLyra.ts';

let linkCode = takeLinkCode();

type Tab = 'today' | 'list' | 'school' | 'you';

/** A modal <dialog>, so a call covers any sheet that happens to be open. */
function CallLayer({ onDismiss, children }: { onDismiss: () => void; children: ReactNode }) {
  const show = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={show} className="call-layer" onCancel={(event) => event.preventDefault()} onClose={onDismiss}>
      {children}
    </dialog>
  );
}

/** The full-screen timer. Escape or the back button just puts it away. */
function FocusLayer({ call, heat, onHide }: { call: Call; heat: number; onHide: () => void }) {
  const show = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={show} className="focus-layer" aria-label="Lock-in timer" onClose={onHide}>
      <FocusScreen call={call} heat={heat} onHide={onHide} />
    </dialog>
  );
}

/**
 * What the back button should do next. Used by the Android app, which asks the
 * page before leaving. True means something was closed.
 */
function useBackButton(goBack: () => boolean) {
  const latest = useRef(goBack);
  latest.current = goBack;
  useEffect(() => {
    const page = window as unknown as { uncookedBack?: () => boolean };
    page.uncookedBack = () => {
      const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
      if (!dialog) return latest.current();
      // A call is only ended with its own buttons.
      if (dialog.classList.contains('call-layer')) return true;
      // Glass sheets slide away when asked to cancel.
      if (dialog.classList.contains('lg-modal')) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      else dialog.close();
      return true;
    };
    return () => void delete page.uncookedBack;
  }, []);
}

function Home({ lyra }: { lyra: Lyra }) {
  const wide = useMedia('(min-width: 860px)');
  const [tab, setTab] = useState<Tab>('today');
  const [youTab, setYouTab] = useState<YouTab | null>(null);
  const [schoolClass, setSchoolClass] = useState<string | null>(null);
  const [chatting, setChatting] = useState(() => startScreen() === 'chat' || Boolean(history.state?.chat));
  const [sheet, setSheet] = useState<'lock' | 'model' | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [showFocus, setShowFocus] = useState(false);
  const [draft, setDraft] = useState('');
  const [palette, setPalette] = useState(false);
  const toast = useToast();
  const tray = usePhotos();
  const calls = useCalls(lyra, toast);
  useNow(60_000);
  // Only the space you are in (plus shared ones and anything with no space) shows, and counts toward the meter.
  const tasks = lyra.tasks.filter((t) => visibleIn(lyra.activeSpace, lyra.spaces, t.spaceId));
  const meter = cookedMeter(tasks, { timeZone: timeZone(), settings: lyra.cooked });
  const cooked = meter.level; // 0 when the meter is off, so the sky stays calm
  const focus = lyra.upcomingCalls.find((c) => c.kind === 'focus');
  const hasKey = Boolean(lyra.keys.mistral || lyra.keys.openrouter);
  const due = sortTasks(tasks);
  const dueNow = due.overdue.length + due.today.length;

  // The chat gets its own history entry, so a browser's back button leaves it.
  const openChat = () => {
    if (wide) return;
    if (!history.state?.chat) history.pushState({ chat: true }, '');
    setChatting(true);
  };
  const closeChat = () => {
    if (history.state?.chat) history.back();
    setChatting(false);
  };
  useEffect(() => {
    const popped = () => setChatting(Boolean(history.state?.chat));
    window.addEventListener('popstate', popped);
    return () => window.removeEventListener('popstate', popped);
  }, []);

  const goTo = (next: Tab) => {
    setTab(next);
    if (chatting) closeChat();
  };
  // Without a key there is only one thing worth doing in settings.
  const openYou = (section?: YouTab) => {
    setSheet(null);
    setYouTab(section ?? null);
    goTo('you');
  };
  const callLyra = () => {
    setSheet(null);
    setShowFocus(false);
    void calls.start();
  };
  // With a timer running, "Lock in" shows it instead of starting another.
  const lockIn = () => {
    if (focus) setShowFocus(true);
    else setSheet('lock');
  };
  const say = (text: string) => {
    openChat();
    lyra.send(text);
  };
  const startWriting = (text: string) => {
    setDraft(text);
    openChat();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Lyra"]')?.focus());
  };

  const focusMessageBox = () => {
    openChat();
    let tries = 0;
    const find = () => {
      const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Lyra"]');
      if (box) box.focus();
      else if (++tries < 12) requestAnimationFrame(find);
    };
    requestAnimationFrame(find);
  };

  // Keyboard: Ctrl or ⌘ + K opens the palette, Alt + 1 to 4 switch screens, / jumps to the message box.
  const keyboard = useRef<(event: KeyboardEvent) => void>(() => {});
  keyboard.current = (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.code === 'KeyK') {
      event.preventDefault();
      // A call is only ended with its own buttons.
      if (calls.opening === null && !calls.incoming) setPalette((open) => !open);
      return;
    }
    if (event.metaKey || event.ctrlKey || typingIn(event.target) || document.querySelector('dialog[open]')) return;
    const screens: Tab[] = ['today', 'list', 'school', 'you'];
    const digit = /^Digit([1-4])$/.exec(event.code);
    if (event.altKey && digit) {
      event.preventDefault();
      const next = screens[Number(digit[1]) - 1]!;
      if (next === 'you' && tab !== 'you') setYouTab(null);
      goTo(next);
    } else if (!event.altKey && event.key === '/') {
      event.preventDefault();
      focusMessageBox();
    }
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keyboard.current(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  // Once the lock-in ends there is nothing left to show.
  useEffect(() => {
    if (!focus) setShowFocus(false);
  }, [focus]);

  useBackButton(() => {
    if (!wide && chatting) {
      closeChat();
      return true;
    }
    // Inside a class, back goes to the list of classes first.
    if (tab === 'school' && schoolClass) {
      setSchoolClass(null);
      return true;
    }
    if (tab !== 'today') {
      setTab('today');
      return true;
    }
    return false;
  });

  useLaunch((launch) => {
    if (launch.do === 'list') {
      setSheet(null);
      goTo('list');
    }
    if (launch.do === 'focus') lockIn();
    // Browsers stay silent until a tap, so only ring through if sound is allowed.
    if (launch.do === 'call') {
      void unlockAudio().then((allowed) => (allowed ? callLyra() : toast('Tap the phone button to call Lyra.')));
    }
    // Shared from another app. It waits in the box until they press send.
    if (launch.text || launch.files.length) {
      setSheet(null);
      openChat();
    }
    if (launch.text) setDraft((was) => (was ? `${was}\n${launch.text}` : launch.text!));
    if (launch.files.length) void tray.add(launch.files);
  });

  const asks: Ask[] = [
    { icon: 'photo', label: 'Scan a syllabus', run: tray.pick },
    { icon: 'book', label: 'Quiz me', run: () => say("quiz me on what's coming up") },
    { icon: 'calendar', label: 'Plan my week', run: () => say('help me plan my week') },
    { icon: 'mail', label: 'Write an email', run: () => startWriting('help me write an email to ') },
    { icon: 'steps', label: 'Break it down', run: () => startWriting('break this into small steps: ') },
    { icon: 'sun', label: 'Morning call', run: () => say('call me every morning at 8 with what is due') },
  ];

  const switchSpace = (id: string | null) =>
    void api('PUT', '/api/spaces/active', { id }).catch((error) => toast(errorText(error)));
  const commands: Command[] = [
    { id: 'go-today', label: 'Today', hint: 'Go to', keys: 'Alt+1', run: () => goTo('today') },
    { id: 'go-list', label: 'List', hint: 'Go to', keys: 'Alt+2', keywords: 'tasks to do', run: () => goTo('list') },
    { id: 'go-school', label: 'School', hint: 'Go to', keys: 'Alt+3', keywords: 'classes grades study flashcards', run: () => goTo('school') },
    { id: 'go-you', label: 'You', hint: 'Go to', keys: 'Alt+4', keywords: 'settings', run: () => openYou() },
    { id: 'go-chat', label: 'Message Lyra', hint: 'Go to', keys: '/', keywords: 'chat text type', run: focusMessageBox },
    { id: 'set-lyra', label: 'Routines, automations and memories', hint: 'Settings', keywords: 'lyra calls history cooked meter spaces', run: () => openYou('lyra') },
    { id: 'set-vault', label: 'Vault', hint: 'Settings', keywords: 'files documents upload search', run: () => openYou('vault') },
    { id: 'set-setup', label: 'API keys, models and spending', hint: 'Settings', keywords: 'mistral openrouter usage backup cap', run: () => openYou('setup') },
    { id: 'set-devices', label: 'Devices', hint: 'Settings', keywords: 'pair phone sync install', run: () => openYou('devices') },
    { id: 'call', label: 'Call Lyra', hint: 'Do', keywords: 'phone voice talk', run: callLyra },
    { id: 'lock', label: focus ? 'Show the lock-in timer' : 'Lock in', hint: 'Do', keywords: 'focus timer pomodoro', run: lockIn },
    { id: 'model', label: 'Choose a texting model', hint: 'Do', keywords: 'mistral openrouter', run: () => setSheet('model') },
    ...asks.map((ask, index) => ({ id: `ask-${index}`, label: ask.label, hint: 'Ask Lyra', run: ask.run })),
    ...(lyra.spaces.some((s) => s.archivedAt === null)
      ? [
          { id: 'space-all', label: 'Show all spaces', hint: 'Space', keywords: 'school work home', run: () => switchSpace(null) },
          ...lyra.spaces
            .filter((s) => s.archivedAt === null)
            .map((s) => ({ id: `space-${s.id}`, label: `Switch to ${s.name}`, hint: 'Space', run: () => switchSpace(s.id) })),
        ]
      : []),
  ];

  const chat = (
    <Chat
      lyra={lyra} heat={cooked} tray={tray} draft={draft} setDraft={setDraft}
      onBack={wide ? undefined : closeChat} onCall={callLyra} onPickModel={() => setSheet('model')}
      onKeys={() => openYou('setup')} onLockIn={lockIn} onOpenPhoto={setPhoto}
    />
  );

  const section = youTab ?? (hasKey ? 'lyra' : 'setup');
  const screen =
    tab === 'list' ? <List tasks={tasks} spaces={lyra.spaces} active={lyra.activeSpace} />
    : tab === 'school' ? <School revision={lyra.schoolRevision} tasks={tasks} vaultRevision={lyra.vaultRevision} openId={schoolClass} onOpen={setSchoolClass} />
    : tab === 'you' ? (
      <You
        tab={section} onTab={setYouTab} keys={lyra.keys} spend={lyra.spend} catalog={lyra.catalog}
        reloadCatalog={lyra.loadCatalog} devicesRevision={lyra.devicesRevision} automationsRevision={lyra.automationsRevision} vaultRevision={lyra.vaultRevision} callsRevision={lyra.callsRevision} calendarRevision={lyra.calendarRevision} activeSpace={lyra.activeSpace} pushKey={lyra.pushKey}
        upcomingCalls={lyra.upcomingCalls} memories={lyra.memories} routines={lyra.routines}
        pendingMemories={lyra.pendingMemories} autoMemory={lyra.autoMemory} cooked={lyra.cooked} spaces={lyra.spaces}
      />
    ) : (
      <Today
        tasks={tasks} meter={meter} spaces={lyra.spaces} activeSpace={lyra.activeSpace} messages={lyra.messages} focus={focus} hasKey={hasKey} typing={lyra.busy} asks={asks}
        onLockIn={lockIn} onShowFocus={() => setShowFocus(true)} onCall={callLyra} onChat={openChat}
        onList={() => goTo('list')} onKeys={() => openYou('setup')}
        waiting={lyra.proposals.filter((p) => p.status === 'proposed').length} calendarRevision={lyra.calendarRevision}
      />
    );

  const tabs = [
    { value: 'today', label: 'Today', icon: <Icon name="home" size={24} /> },
    ...(wide ? [] : [{ value: 'chat', label: 'Lyra', icon: <Icon name="chat" size={24} /> }]),
    {
      value: 'list', label: 'List',
      icon: (
        <span className="tab-icon">
          <Icon name="list" size={24} />
          {dueNow > 0 && <span className="count" aria-hidden="true">{dueNow}</span>}
        </span>
      ),
    },
    { value: 'school', label: 'School', icon: <Icon name="book" size={24} /> },
    { value: 'you', label: 'You', icon: <Icon name="person" size={24} /> },
  ];
  const bar = (
    <nav className="tabs" aria-label="Screens">
      <TabBar
        key={wide ? 'wide' : 'narrow'} items={tabs} value={tab}
        onValueChange={(next) => {
          if (next === 'chat') return openChat();
          if (next === 'you' && tab !== 'you') setYouTab(null);
          setTab(next as Tab);
        }}
      />
    </nav>
  );

  const inChat = !wide && chatting;

  return (
    <>
      <Sky heat={cooked} />
      <OfflineNotice stale={lyra.stale} connected={lyra.connected} />
      <div className={wide ? 'app wide' : 'app'}>
        {!inChat && (
          <div className="side">
            <div className="side-screen" key={tab}>{screen}</div>
            {bar}
          </div>
        )}
        {(wide || inChat) && chat}
      </div>

      <Palette open={palette} onClose={() => setPalette(false)} commands={commands} />
      <PhotoInputs tray={tray} onPicked={openChat} />
      <ModelPicker
        open={sheet === 'model'} catalog={lyra.catalog} onClose={() => setSheet(null)} onManage={() => openYou('setup')}
      />
      <LockInSheet
        open={sheet === 'lock'} onClose={() => setSheet(null)}
        onStarted={() => {
          setSheet(null);
          setShowFocus(true);
        }}
      />
      {showFocus && focus && <FocusLayer call={focus} heat={cooked} onHide={() => setShowFocus(false)} />}
      <Modal open={photo !== null} onClose={() => setPhoto(null)} label="Photo" className="viewer">
        <img src={photo ?? ''} alt="Attached photo, full size" />
        <button type="button" className="viewer-close" aria-label="Close photo" onClick={() => setPhoto(null)}>
          <Icon name="close" />
        </button>
      </Modal>
      {calls.incoming && (
        <CallLayer onDismiss={calls.decline}>
          <IncomingCall call={calls.incoming} heat={cooked} onAnswer={calls.answer} onDecline={calls.decline} />
        </CallLayer>
      )}
      {calls.opening !== null && (
        <CallLayer onDismiss={calls.end}>
          <CallScreen lyra={lyra} opening={calls.opening} heat={cooked} onEnd={calls.end} />
        </CallLayer>
      )}
    </>
  );
}

export function App() {
  const lyra = useLyra();
  const ready = lyra.status === 'ready';
  // Paired and loaded, so the phone app can start waiting for calls.
  useEffect(() => {
    if (ready) android?.ready();
  }, [ready]);
  let screen;
  const paired = () => {
    linkCode = ''; // used up
    lyra.reload();
  };
  if (lyra.status === 'unpaired') screen = <><Sky /><Pairing linkCode={linkCode} onPaired={paired} /></>;
  else if (lyra.status === 'ready') screen = <Home lyra={lyra} />;
  else {
    screen = (
      <>
        <Sky />
        <main className="gate">
          <LyraMark size={96} />
          <p className="muted" role="status">
            {lyra.status === 'offline' ? "Can't reach your server. Trying again…" : 'Waking Lyra up…'}
          </p>
          {android && lyra.status === 'offline' && (
            <button type="button" className="text-button" onClick={() => android!.changeServer()}>Change server</button>
          )}
        </main>
      </>
    );
  }
  return (
    <LogosContext.Provider value={lyra.logos}>
      <ToastProvider>{screen}</ToastProvider>
    </LogosContext.Provider>
  );
}
