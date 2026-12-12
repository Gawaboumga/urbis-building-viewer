import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { suggestAddresses } from '../services/api';
import type { AddressSuggestion, SuggestionSource } from '../types';
import Icon from './Icon';

const MIN_LENGTH = 4;
const DEBOUNCE_MS = 300;

interface Props {
  onSelect: (suggestion: AddressSuggestion) => void;
}

type Status = 'idle' | 'loading' | 'error';

function boxesLabel(boxes: string[]) {
  if (boxes.length === 0) return null;
  return boxes.length <= 3 ? `Box ${boxes.join(', ')}` : `${boxes.length} boxes`;
}

export default function SearchBar({ onSelect }: Props) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AddressSuggestion[]>([]);
  const [source, setSource] = useState<SuggestionSource | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const timer = useRef<number | undefined>(undefined);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    abort.current?.abort();
  }, []);

  function handleChange(value: string) {
    setQuery(value);
    setActive(-1);
    window.clearTimeout(timer.current);
    abort.current?.abort();
    const text = value.trim();
    if (text.length < MIN_LENGTH) {
      setResults([]);
      setStatus('idle');
      return;
    }
    setStatus('loading');
    timer.current = window.setTimeout(async () => {
      const controller = new AbortController();
      abort.current = controller;
      try {
        const response = await suggestAddresses(text, 20, controller.signal);
        setResults(response.suggestions);
        setSource(response.source);
        setStatus('idle');
        setOpen(true);
      } catch {
        if (controller.signal.aborted) return;
        setResults([]);
        setStatus('error');
      }
    }, DEBOUNCE_MS);
  }

  function choose(suggestion: AddressSuggestion) {
    setQuery(suggestion.label);
    setOpen(false);
    setActive(-1);
    onSelect(suggestion);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault();
      setOpen(true);
      setActive(i => (i + 1) % results.length);
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault();
      setActive(i => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === 'Enter' && open) {
      const pick = results[active] ?? results[0];
      if (pick) {
        e.preventDefault();
        choose(pick);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  const showList = open && query.trim().length >= MIN_LENGTH && status !== 'loading';

  return (
    <div className="search">
      <div className="search__field">
        <Icon name="search" />
        <input
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          placeholder="Search an address — e.g. Rue de la Loi 16"
          value={query}
          onChange={e => handleChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          autoComplete="off"
          spellCheck={false}
        />
        {status === 'loading' && <span className="spinner" aria-label="Searching" />}
      </div>

      {showList && (
        <ul id={listId} role="listbox" className="search__list">
          {status === 'error' && <li className="search__empty">Search failed. Please retry.</li>}
          {status === 'idle' && results.length === 0 && <li className="search__empty">No matching address.</li>}
          {results.map((s, i) => (
            <li
              key={`${s.label}-${i}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className="search__option"
              onMouseDown={e => e.preventDefault()}
              onClick={() => choose(s)}
              onMouseEnter={() => setActive(i)}
            >
              <span className="search__primary">
                {s.street_name_french ?? s.street_name_dutch} {s.police_number}
              </span>
              <span className="search__secondary">
                {[s.postal_code, s.municipality_name_french].filter(Boolean).join(' ')}
                {boxesLabel(s.box_numbers) && <span title={s.box_numbers.join(', ')}> · {boxesLabel(s.box_numbers)}</span>}
              </span>
            </li>
          ))}
          {source && results.length > 0 && (
            <li className="search__source" aria-hidden="true">
              {source === 'urbis' ? 'Results from UrbIS geocoding' : 'Results from local address index'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
