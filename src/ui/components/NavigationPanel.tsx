/**
 * Section F - Navigation: auto-next, auto-previous behavior,
 * stop-on-unresolved and wait-for-dynamic-sections.
 */
import { usePanel } from '../state/SessionContext';
import type { NavigationConfig } from '../../shared/messaging';

/** Navigation behavior card. */
export function NavigationPanel() {
  const { state, patchSettings } = usePanel();
  const navigation = state.settings.navigation;

  const update = (patch: Partial<NavigationConfig>) => {
    patchSettings({ navigation: { ...navigation, ...patch } });
  };

  return (
    <section className="card">
      <h2 className="card-title">Navigation</h2>
      <div className="check-group">
        <label>
          <input
            type="checkbox"
            checked={navigation.autoNext}
            onChange={() => update({ autoNext: !navigation.autoNext })}
          />
          Automatically move to the next section
        </label>
        <label>
          <input
            type="checkbox"
            checked={navigation.stopOnUnresolved}
            onChange={() => update({ stopOnUnresolved: !navigation.stopOnUnresolved })}
          />
          Stop when a question cannot be resolved
        </label>
        <label>
          <input
            type="checkbox"
            checked={navigation.waitForDynamicSections}
            onChange={() => update({ waitForDynamicSections: !navigation.waitForDynamicSections })}
          />
          Wait for dynamic sections to load
        </label>
      </div>
      <div className="card-section">
        <label className="field-row grow">
          <span className="q-label">Auto-previous</span>
          <select
            value={navigation.autoPrevious}
            onChange={(event) =>
              update({ autoPrevious: event.target.value as NavigationConfig['autoPrevious'] })
            }
          >
            <option value="disabled">Disabled</option>
            <option value="back_and_forth">Back and forth</option>
          </select>
        </label>
      </div>
    </section>
  );
}
