import { For, Show, type Component } from 'solid-js';
import './ProjectSwitchStatus.css';

interface ProjectSwitchStatusProps {
  name: string;
  compact?: boolean;
}

const rowWidths = ['56%', '78%', '46%', '65%', '52%'];

export const ProjectSwitchStatus: Component<ProjectSwitchStatusProps> = (props) => (
  <div class="project-switch-status" classList={{ 'project-switch-compact': props.compact }}>
    <p class="project-switch-label" role="status">
      Opening <strong>{props.name}</strong>…
    </p>
    <Show when={!props.compact}>
      <div class="project-switch-rows" aria-hidden="true">
        <For each={rowWidths}>
          {(width) => (
            <div class="project-switch-row" style={{ width }}>
              <span />
            </div>
          )}
        </For>
      </div>
    </Show>
  </div>
);
