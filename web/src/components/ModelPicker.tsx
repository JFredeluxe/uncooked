import { useState } from 'react';
import { api, errorText } from '../api.ts';
import { priceLabel, usd } from '../format.ts';
import { Icon } from '../icons.tsx';
import type { Catalog, Model, ModelGroup, Route } from '../types.ts';
import { Modal, RouteBadge, useToast } from './ui.tsx';

const HEADINGS: Record<Route, string> = { mistral: 'On your Mistral key', openrouter: 'On OpenRouter' };

function describe(group: ModelGroup) {
  const routes = new Set(group.models.map((m) => m.route));
  const via = routes.size === 2 ? 'Mistral key first, then OpenRouter' : routes.has('mistral') ? 'Mistral key' : 'OpenRouter';
  const prices = group.models.flatMap((m) => (m.input === null ? [] : [m.input]));
  return { via, from: prices.length ? `from ${usd(Math.min(...prices))}` : '', mixed: routes.size === 2 };
}

function Row({ model, selected, onPick }: { model: Model; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" className="model-row" aria-pressed={selected} onClick={onPick}>
      <RouteBadge route={model.route} />
      <span className="model-name">
        {model.name}
        {model.vision && (
          <span className="sees" title="Can see photos">
            <Icon name="photo" size={13} />
            <span className="sr-only">, can see photos</span>
          </span>
        )}
      </span>
      {selected && <Icon name="check" size={16} />}
      <span className="price">{priceLabel(model)}</span>
    </button>
  );
}

function Body({ catalog, onClose, onManage }: { catalog: Catalog | null; onClose: () => void; onManage: () => void }) {
  const toast = useToast();
  const groups = catalog?.groups ?? [];
  const current = groups.find((g) => g.models.some((m) => m.key === catalog?.selected));
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const open = openGroup ?? current?.name ?? groups[0]?.name;

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = !words.length
    ? groups
    : groups
        .map((g) => ({
          ...g,
          models: g.models.filter((m) => {
            const text = `${g.name} ${m.name} ${m.id} ${m.route}`.toLowerCase();
            return words.every((w) => text.includes(w));
          }),
        }))
        .filter((g) => g.models.length > 0);

  const pick = async (model: Model) => {
    onClose();
    try {
      await api('PUT', '/api/model', { key: model.key });
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <div className="picker-body">
      <header className="picker-head">
        <h2>Texting model</h2>
        <span className="muted small">per 1M tokens, in / out</span>
      </header>
      {Object.entries(catalog?.errors ?? {}).map(([route, error]) => (
        <p className="error small" key={route}>{route === 'mistral' ? 'Mistral' : 'OpenRouter'}: {error}</p>
      ))}
      {groups.length === 0 ? (
        <p className="muted picker-empty">
          {catalog ? 'Add a Mistral or OpenRouter key to see models.' : 'Loading models…'}
        </p>
      ) : (
        <>
          <label className="search">
            <Icon name="search" size={16} />
            <input
              type="search" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models" aria-label="Search models"
            />
          </label>
          <div className="picker-list">
            {shown.map((group) => {
              const { via, from, mixed } = describe(group);
              const expanded = words.length > 0 || open === group.name;
              return (
                <section key={group.name} className="group">
                  <h3>
                    <button
                      type="button" className="group-head" aria-expanded={expanded}
                      onClick={() => setOpenGroup(expanded ? '' : group.name)}
                    >
                      <span className="group-title">
                        <strong>{group.name}</strong>
                        <span className="muted small">{via}</span>
                      </span>
                      <span className="muted small">{from}</span>
                      <span className="chevron"><Icon name="down" size={16} /></span>
                    </button>
                  </h3>
                  {expanded && (
                    <div className="group-models">
                      {group.models.map((model, index) => (
                        <div key={model.key}>
                          {mixed && group.models[index - 1]?.route !== model.route && (
                            <p className="muted small route-heading">{HEADINGS[model.route]}</p>
                          )}
                          <Row model={model} selected={model.key === catalog?.selected} onPick={() => pick(model)} />
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
            {shown.length === 0 && <p className="muted picker-empty">No models match “{query}”.</p>}
          </div>
        </>
      )}
      <footer className="picker-foot">
        <button type="button" className="soft" onClick={onManage}>Keys and model IDs</button>
        <button type="button" className="soft" onClick={onClose}>Close</button>
      </footer>
    </div>
  );
}

export function ModelPicker(props: { open: boolean; catalog: Catalog | null; onClose: () => void; onManage: () => void }) {
  return (
    <Modal open={props.open} onClose={props.onClose} label="Choose a texting model" className="picker">
      <Body catalog={props.catalog} onClose={props.onClose} onManage={props.onManage} />
    </Modal>
  );
}
