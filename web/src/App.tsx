import { useCallback, useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { android } from './android.ts';
import { CallScreen } from './call/CallScreen.tsx';
import { IncomingCall } from './call/IncomingCall.tsx';
import { useCalls } from './call/useCalls.ts';
import { Composer, usePhotos } from './components/Composer.tsx';
import { Messages } from './components/Messages.tsx';
import { ModelPicker } from './components/ModelPicker.tsx';
import { AdminSheet } from './components/Admin.tsx';
import { Pairing, takeLinkCode } from './components/Pairing.tsx';
import { TasksSheet } from './components/Tasks.tsx';
import { Background, LogosContext, Modal, Orb, RouteBadge, ToastProvider, useToast } from './components/ui.tsx';
import { dueLabel, howCooked, sortTasks } from './format.ts';
import { Icon } from './icons.tsx';
import type { Task } from './types.ts';
import { useLyra, type Lyra } from './useLyra.ts';

let linkCode = takeLinkCode();

function SidebarList({ title, tasks, onOpen }: { title: string; tasks: Task[]; onOpen: () => void }) {
  if (tasks.length === 0) return null;
  return (
    <section>
      <h2 className="section-title">{title}</h2>
      {tasks.slice(0, 4).map((task) => (
        <button type="button" className="side-task" key={task.id} onClick={onOpen}>
          <span>{task.title}</span>
          {task.due && <span className="small muted">{dueLabel(task.due)}</span>}
        </button>
      ))}
    </section>
  );
}

function Sidebar({ tasks, onTasks, onAdmin }: { tasks: Task[]; onTasks: () => void; onAdmin: () => void }) {
  const groups = sortTasks(tasks);
  const now = [...groups.overdue, ...groups.today];
  return (
    <aside className="sidebar">
      <div className="brand">
        <Orb size={40} />
        <div>
          <h1>Uncooked</h1>
          <span className="small muted">{howCooked(tasks)}</span>
        </div>
      </div>
      <div className="side-scroll">
        <SidebarList title="Do today" tasks={now} onOpen={onTasks} />
        <SidebarList title="Coming up" tasks={groups.later} onOpen={onTasks} />
        {now.length + groups.later.length === 0 && <p className="muted small">No deadlines yet.</p>}
      </div>
      <button type="button" className="soft" onClick={onTasks}>Your list</button>
      <button type="button" className="soft" onClick={onAdmin}>Admin</button>
    </aside>
  );
}

function Welcome({ lyra, onKeys, onPhoto }: { lyra: Lyra; onKeys: () => void; onPhoto: () => void }) {
  const hasKey = lyra.keys.mistral || lyra.keys.openrouter;
  return (
    <div className="welcome">
      <Orb size={84} />
      {hasKey ? (
        <>
          <h2>Hey, I'm Lyra</h2>
          <p className="muted">Text me what's on your plate, or send a photo of a syllabus, bill or flyer.</p>
          <div className="starters">
            <button type="button" className="chip" onClick={onPhoto}>
              <Icon name="photo" size={16} /> Send a photo
            </button>
            <button type="button" className="chip" onClick={() => lyra.send('help me get organized this week')}>
              <Icon name="spark" size={16} /> Get me organized
            </button>
          </div>
        </>
      ) : (
        <>
          <h2>Wake Lyra up</h2>
          <p className="muted">Add your Mistral or OpenRouter key and she can start texting.</p>
          <button type="button" className="primary" onClick={onKeys}>Add a key</button>
        </>
      )}
    </div>
  );
}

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

function Chat({ lyra }: { lyra: Lyra }) {
  const [sheet, setSheet] = useState<'tasks' | 'admin' | null>(null);
  const [picking, setPicking] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const tray = usePhotos();
  const calls = useCalls(lyra, useToast());
  const { model } = lyra;
  const groups = sortTasks(lyra.tasks);
  const dueNow = groups.overdue.length + groups.today.length;
  const openAdmin = () => {
    setPicking(false);
    setSheet('admin');
  };

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  const drop = {
    onDragOver: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      void tray.add(event.dataTransfer.files);
    },
  };

  return (
    <div className="app">
      <Sidebar tasks={lyra.tasks} onTasks={() => setSheet('tasks')} onAdmin={openAdmin} />
      <main className="chat" {...drop}>
        <div className="column">
          <header className="chat-head">
            <Orb size={40} />
            <div className="who">
              <h2>Lyra</h2>
              <span className="presence" role="status">
                <i className={lyra.connected ? 'dot on' : 'dot'} aria-hidden="true" />
                {lyra.connected ? (lyra.busy ? 'Typing…' : <span className="online-word">Online</span>) : 'Reconnecting…'}
              </span>
              <button
                type="button" className="model-pill" aria-haspopup="dialog"
                aria-label={model ? `Change model. Current model: ${model.name}` : 'Choose a model'}
                onClick={() => setPicking(true)}
              >
                {model && <RouteBadge route={model.route} />}
                <span className="model-current">{model?.name ?? 'No model'}</span>
                <Icon name="down" size={12} />
              </button>
            </div>
            <button type="button" className="square" aria-label="Call Lyra" onClick={() => {
              setSheet(null);
              void calls.start();
            }}>
              <Icon name="phone" />
            </button>
            <button
              type="button" className="square mobile-only" aria-label={dueNow ? `Your list, ${dueNow} due` : 'Your list'}
              onClick={() => setSheet('tasks')}
            >
              <Icon name="tasks" />
              {dueNow > 0 && <span className="count" aria-hidden="true">{dueNow}</span>}
            </button>
            <button type="button" className="square mobile-only" aria-label="Admin" onClick={openAdmin}>
              <Icon name="more" />
            </button>
          </header>

          <Messages
            messages={lyra.messages} pending={lyra.pending} tasks={lyra.tasks} calls={lyra.upcomingCalls}
            onOpenPhoto={setPhoto} onResend={lyra.resend} onDiscard={lyra.discard}
            empty={<Welcome lyra={lyra} onKeys={openAdmin} onPhoto={tray.pick} />}
          />

          <Composer
            tray={tray} model={model} busy={lyra.busy} onSend={lyra.send} onSwitchModel={() => setPicking(true)}
          />
        </div>
        {dragging && <div className="drop-zone">Drop photos to attach</div>}
      </main>

      <ModelPicker open={picking} catalog={lyra.catalog} onClose={() => setPicking(false)} onManage={openAdmin} />
      <TasksSheet open={sheet === 'tasks'} tasks={lyra.tasks} onClose={() => setSheet(null)} />
      <AdminSheet
        open={sheet === 'admin'} onClose={() => setSheet(null)} keys={lyra.keys} spend={lyra.spend}
        catalog={lyra.catalog} reloadCatalog={lyra.loadCatalog} devicesRevision={lyra.devicesRevision}
        pushKey={lyra.pushKey} upcomingCalls={lyra.upcomingCalls}
      />
      <Modal open={photo !== null} onClose={() => setPhoto(null)} label="Photo" className="viewer">
        <img src={photo ?? ''} alt="Attached photo, full size" />
        <button type="button" className="icon-button" aria-label="Close photo" onClick={() => setPhoto(null)}>
          <Icon name="close" />
        </button>
      </Modal>
      {calls.incoming && <CallLayer onDismiss={calls.decline}><IncomingCall call={calls.incoming} onAnswer={calls.answer} onDecline={calls.decline} /></CallLayer>}
      {calls.opening !== null && <CallLayer onDismiss={calls.end}><CallScreen lyra={lyra} opening={calls.opening} onEnd={calls.end} /></CallLayer>}
    </div>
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
  if (lyra.status === 'unpaired') screen = <Pairing linkCode={linkCode} onPaired={paired} />;
  else if (lyra.status === 'ready') screen = <Chat lyra={lyra} />;
  else {
    screen = (
      <main className="gate">
        <Orb size={72} />
        <p className="muted" role="status">
          {lyra.status === 'offline' ? "Can't reach your server. Trying again…" : 'Waking Lyra up…'}
        </p>
        {android && lyra.status === 'offline' && (
          <button type="button" className="pill" onClick={() => android!.changeServer()}>Change server</button>
        )}
      </main>
    );
  }
  return (
    <LogosContext.Provider value={lyra.logos}>
      <ToastProvider>
        <Background />
        {screen}
      </ToastProvider>
    </LogosContext.Provider>
  );
}
