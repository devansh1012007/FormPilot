/**
 * Side panel entry point. Renders the FormPilot control surface into
 * #root and loads the panel stylesheet.
 */
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/app.css';

const rootElement = document.getElementById('root');

if (rootElement) {
  ReactDOM.createRoot(rootElement).render(<App />);
}
