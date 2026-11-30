import { ChevronDown, Search, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { EmptyState, SectionCard } from '../../components/ui';
import { CATEGORIES, CATEGORY_LABELS, EXERCISE_CATALOG, MUSCLE_LABELS, searchExercises } from '../../constants/exercises';
import { MUSCLE_IDS } from '../../constants/muscles';
import { useAppData } from '../../context/AppDataContext';
import { useTheme } from '../../context/ThemeContext';
import { DESKTOP_QUERY, useMediaQuery } from '../../hooks/useMediaQuery';
import { readPersisted, usePersistentState, writePersisted } from '../../hooks/usePersistentState';
import { playClick } from '../../utils/audio';
import { stimulusThreshold } from '../../utils/metrics';
import { MuscleMap } from '../analytics/MuscleMap';
import { ExerciseDetail } from './ExerciseDetail';

// Posición de la lista (página en el celular, lista con scroll propio en escritorio): se recuerda entre visitas.
const SCROLL_KEY = 'library:scroll';
const SAVE_DELAY_MS = 400;
const isScrollState = (value) => Number.isFinite(value?.page) && Number.isFinite(value?.list);

/*
 * Guarda una posición con retardo. El retardo es a propósito: al cambiar de pestaña la app sube la página a 0
 * mientras esta pestaña todavía está montada; la limpieza del desmontaje cancela ese guardado y no se pierde la posición.
 */
const useDelayedScrollSaver = () => {
  const timerRef = useRef(null);
  const cancel = useCallback(() => window.clearTimeout(timerRef.current), []);
  const save = useCallback((patch) => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      writePersisted(SCROLL_KEY, { ...readPersisted(SCROLL_KEY, { page: 0, list: 0 }, isScrollState), ...patch });
    }, SAVE_DELAY_MS);
  }, []);
  useEffect(() => cancel, [cancel]);
  return { save, cancel };
};

// Ejercicios que entrenan un músculo: al menos 10 % del estímulo (5 % en manos y pies, como en Analíticas).
const MIN_LIBRARY_SHARE = 0.1;
const exercisesForMuscle = (results, muscleId) => {
  const threshold = Math.min(MIN_LIBRARY_SHARE, stimulusThreshold(muscleId));
  return results
    // La ficha guarda porcentajes enteros (40 = 40 %); se pasa a fracción para compararla con el umbral.
    .map((result) => ({ ...result, share: (result.entry.distribution?.[muscleId] ?? 0) / 100 }))
    .filter(({ share }) => share >= threshold)
    .sort((a, b) => b.share - a.share || a.entry.name.localeCompare(b.entry.name, 'es'));
};

/*
 * Mapa del cuerpo para buscar por músculo: cada músculo se pinta según cuántos ejercicios lo entrenan
 * y al tocarlo la lista muestra solo esos ejercicios (ordenados por cuánto lo trabajan).
 */
const BodyFinder = ({ selectedMuscle, onSelect }) => {
  const { user } = useAppData();
  const { chart } = useTheme();
  const counts = useMemo(() => {
    const all = searchExercises('');
    return Object.fromEntries(MUSCLE_IDS.map((muscleId) => [muscleId, exercisesForMuscle(all, muscleId).length]));
  }, []);
  const levelOf = (count) => (count >= 60 ? 5 : count >= 35 ? 4 : count >= 20 ? 3 : count >= 10 ? 2 : count > 0 ? 1 : 0);
  return (
    <SectionCard title="Buscar por músculo" subtitle="Toca un músculo para ver los ejercicios que lo entrenan" collapseKey="library:body-map">
      <MuscleMap
        gender={user?.gender}
        mode="stimulus"
        selectedMuscle={selectedMuscle}
        onSelect={onSelect}
        colorFor={(muscleId) => chart.stimulus[levelOf(counts[muscleId])]}
        describe={(muscleId) => `${MUSCLE_LABELS[muscleId] ?? muscleId}: ${counts[muscleId]} ejercicios lo entrenan`}
        legend={<p className="text-center text-xs text-muted">Más oscuro = más ejercicios disponibles para ese músculo</p>}
        hint="Toca otra vez el músculo para quitar el filtro."
      />
    </SectionCard>
  );
};

const ExerciseRow = ({ entry, matchedAlias, share, isSelected, onSelect }) => (
  <li>
    <button type="button" aria-current={isSelected || undefined}
      className={`flex w-full min-w-0 items-center gap-2 border-b divider px-3 py-2.5 text-left last:border-b-0 ${isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-2)]'}`}
      onClick={() => onSelect(entry.name)}>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-bold ${isSelected ? 'text-accent' : ''}`}>{entry.name}</span>
        <span className="block truncate text-xs text-muted">
          {CATEGORY_LABELS[entry.category]}{matchedAlias && ` · "${matchedAlias}"`}
        </span>
      </span>
      {share !== undefined && <span className="shrink-0 text-xs font-bold text-secondary">{Math.round(share * 100)}%</span>}
    </button>
  </li>
);

// Grupo plegable de una categoría; recuerda si quedó abierto (por dispositivo).
const CategoryGroup = ({ categoryId, items, selectedName, onSelect }) => {
  const [isOpen, setIsOpen] = usePersistentState(`library:group:${categoryId}`, false, (value) => typeof value === 'boolean');
  return (
    <details className="group border-b divider last:border-b-0" open={isOpen} onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-bold hover:bg-[var(--surface-2)]">
        <span className="min-w-0 truncate">{CATEGORY_LABELS[categoryId] ?? categoryId} <span className="font-semibold text-muted">· {items.length}</span></span>
        <ChevronDown size={16} className="shrink-0 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <ul className="border-t divider">
        {items.map(({ entry, matchedAlias }) => (
          <ExerciseRow key={entry.name} entry={entry} matchedAlias={matchedAlias} isSelected={entry.name === selectedName} onSelect={onSelect} />
        ))}
      </ul>
    </details>
  );
};

const ExerciseList = ({ query, onQueryChange, category, onCategoryChange, muscle, onMuscleChange, selectedName, onSelect }) => {
  const listRef = useRef(null);
  const { save: saveScroll } = useDelayedScrollSaver();
  // Escritorio: la lista tiene scroll propio; se restaura donde quedó.
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = readPersisted(SCROLL_KEY, { page: 0, list: 0 }, isScrollState).list;
  }, []);
  const results = useMemo(
    () => {
      const found = searchExercises(query).filter(({ entry }) => !category || entry.category === category);
      return muscle ? exercisesForMuscle(found, muscle) : found;
    },
    [query, category, muscle],
  );
  // Sin búsqueda ni músculo: grupos plegables por categoría. Con filtro: lista directa (ordenada por relevancia).
  const isGrouped = !query.trim() && !muscle;
  const groups = useMemo(() => {
    if (!isGrouped) return [];
    const byCategory = new Map();
    results.forEach((result) => {
      if (!byCategory.has(result.entry.category)) byCategory.set(result.entry.category, []);
      byCategory.get(result.entry.category).push(result);
    });
    return CATEGORIES.filter(({ id }) => byCategory.has(id)).map(({ id }) => ({ id, items: byCategory.get(id) }));
  }, [isGrouped, results]);
  return (
    <div className="flex flex-col gap-3">
      {/*
        Móvil: la lista NO tiene scroll propio (antes su final quedaba debajo de la barra de navegación inferior);
        se desplaza con la página y el buscador queda fijo debajo del encabezado. Escritorio: lista con scroll propio.
      */}
      <div className="library-search sticky z-10 -mx-4 space-y-2 px-4 pb-2 pt-1 lg:static lg:mx-0 lg:px-0 lg:pb-0 lg:pt-0">
        <div className="relative">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
          <input className="input pl-9" placeholder="Buscar (ej: pájaro, curl, sentadilla)" aria-label="Buscar ejercicio"
            value={query} onChange={(event) => onQueryChange(event.target.value)} />
        </div>
        <select aria-label="Filtrar por categoría" className="input" value={category} onChange={(event) => onCategoryChange(event.target.value)}>
          <option value="">Todas las categorías</option>
          {CATEGORIES.filter(({ id }) => id !== 'OTROS').map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      {muscle && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-bold">Entrenan: {MUSCLE_LABELS[muscle]}</span>
          <button type="button" className="chip shrink-0" aria-label="Quitar filtro de músculo" onClick={() => { playClick(); onMuscleChange(null); }}>
            <X size={14} aria-hidden /> Quitar
          </button>
        </div>
      )}
      <p className="text-xs text-muted">{results.length} ejercicio(s){muscle ? ' · % = cuánto trabaja ese músculo' : ''}</p>
      <div ref={listRef} className="rounded-xl border divider lg:max-h-[calc(100dvh-20rem)] lg:overflow-y-auto lg:overscroll-contain" aria-label="Ejercicios"
        onScroll={(event) => saveScroll({ list: event.currentTarget.scrollTop })}>
        {isGrouped ? groups.map((group) => (
          <CategoryGroup key={group.id} categoryId={group.id} items={group.items} selectedName={selectedName} onSelect={onSelect} />
        )) : (
          <ul>
            {results.map(({ entry, matchedAlias, share }) => (
              <ExerciseRow key={entry.name} entry={entry} matchedAlias={matchedAlias} share={share} isSelected={entry.name === selectedName} onSelect={onSelect} />
            ))}
          </ul>
        )}
        {results.length === 0 && <p className="p-4 text-center text-sm text-muted">Sin resultados.</p>}
      </div>
    </div>
  );
};

/**
 * Biblioteca de ejercicios: lista navegable + ficha con ilustraciones del movimiento, diagrama de músculos,
 * técnica, consejos y errores comunes (ver constants/exerciseGuides.js, constants/guides/ y constants/figures/).
 */
export const ExerciseLibraryTab = () => {
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  // Búsqueda, categoría y ejercicio abierto se recuerdan: al volver se sigue en el mismo lugar de la lista.
  const [query, setQuery] = usePersistentState('library:query', '', (value) => typeof value === 'string');
  const [category, setCategory] = usePersistentState('library:category', '', (value) => typeof value === 'string');
  const [selectedName, setSelectedName] = usePersistentState('library:selected', null, (value) => value === null || Boolean(EXERCISE_CATALOG[value]));
  const [muscle, setMuscle] = usePersistentState('library:muscle', null, (value) => value === null || MUSCLE_IDS.includes(value));
  const selected = selectedName ? EXERCISE_CATALOG[selectedName] : null;
  const isListVisible = isDesktop || !selected;
  const { save: saveScroll, cancel: cancelScrollSave } = useDelayedScrollSaver();

  // Celular: la lista se desplaza con la página → se guarda el scroll de la página mientras la lista está a la vista.
  useEffect(() => {
    if (isDesktop || selected) return undefined;
    const handleScroll = () => saveScroll({ page: window.scrollY });
    window.addEventListener('scroll', handleScroll, { passive: true });
    // Al abrir una ficha se descarta el guardado pendiente (el salto al inicio de la ficha no es tu posición).
    return () => {
      window.removeEventListener('scroll', handleScroll);
      cancelScrollSave();
    };
  }, [isDesktop, selected, saveScroll, cancelScrollSave]);

  // Al volver de la ficha (o al entrar a la pestaña) la lista aparece donde la dejaste.
  useLayoutEffect(() => {
    if (!isDesktop && isListVisible) window.scrollTo({ top: readPersisted(SCROLL_KEY, { page: 0, list: 0 }, isScrollState).page });
  }, [isDesktop, isListVisible]);

  const select = (name) => {
    playClick();
    if (!isDesktop) {
      // Desde la lista se guarda la posición al instante; desde una alternativa dentro de la ficha no se toca.
      if (!selected) writePersisted(SCROLL_KEY, { ...readPersisted(SCROLL_KEY, { page: 0, list: 0 }, isScrollState), page: window.scrollY });
      window.scrollTo({ top: 0 });
    }
    setSelectedName(name);
  };

  const list = (
    <ExerciseList query={query} onQueryChange={setQuery} category={category} onCategoryChange={setCategory}
      muscle={muscle} onMuscleChange={setMuscle} selectedName={selectedName} onSelect={select} />
  );
  const bodyFinder = <BodyFinder selectedMuscle={muscle} onSelect={setMuscle} />;

  // Móvil: lista o ficha (una a la vez). Escritorio: lista fija a la izquierda + ficha.
  if (!isDesktop) {
    return selected
      ? <ExerciseDetail exercise={selected} onBack={() => { playClick(); setSelectedName(null); }} onSelect={select} />
      : <div className="space-y-4">{bodyFinder}<div className="card p-4">{list}</div></div>;
  }

  return (
    <div className="grid grid-cols-[minmax(0,320px)_minmax(0,1fr)] items-start gap-6">
      <div className="card sticky top-20 p-4">{list}</div>
      {/* El mapa queda siempre arriba de la ficha (plegable): se puede cambiar de músculo sin cerrar el ejercicio. */}
      <div className="min-w-0 space-y-4">
        {bodyFinder}
        {selected
          ? <ExerciseDetail exercise={selected} onSelect={select} />
          : <EmptyState icon={Search} title="Elige un ejercicio" description="Verás cómo se ejecuta, qué músculos trabaja, la técnica paso a paso, consejos y errores comunes." />}
      </div>
    </div>
  );
};
