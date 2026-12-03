import { Game } from './Game';
import { installDebugApi } from './debug';
import './styles.css';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
if (!canvas) throw new Error('game canvas is missing');

const params = new URLSearchParams(window.location.search);
const game = new Game(canvas, document.getElementById('ui-root')!);
if (params.has('debug')) installDebugApi(game);
game.start();
