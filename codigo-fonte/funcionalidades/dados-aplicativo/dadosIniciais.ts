import type {Recurso} from './tipos';

// Páginas iniciais de categorias exibidas na primeira utilização.
export const paginasCategoriasIniciais = [['Fazenda', 'Aventura']];

// Estoque demonstrativo inicial: Madeira aparece em dois jogos para mostrar estoques independentes.
export const recursosIniciais: Recurso[] = [
  {id: 'teste-1', icon: '*', name: 'Madeira', quantity: 'x18', category: 'Fazenda'},
  {id: 'teste-2', icon: '#', name: 'Ferro', quantity: 'x5', category: 'Fazenda'},
  {id: 'teste-3', icon: '+', name: 'Pedra', quantity: 'x0', category: 'Fazenda'},
  {id: 'teste-4', icon: '*', name: 'Madeira', quantity: 'x3', category: 'Aventura'},
  {id: 'teste-5', icon: '%', name: 'Cristal', quantity: 'x7', category: 'Aventura'},
];
