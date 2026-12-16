import React from 'react';

/*
 * Apple TV–style top segmented tab bar. Focus is handled by the global
 * [data-focusable] rules in styles.css.
 */
export default function TabBar({ value, onChange, tabs }) {
  return (
    <nav className="tabbar" role="tablist" aria-label="Sections">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          data-focusable
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </nav>
  );
}
