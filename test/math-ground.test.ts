import { describe, it, expect } from 'vitest';
import { mathGround } from '../benchmark/datasets/math.js';
import { grade } from '../benchmark/graders/grader.js';
import { normalize } from '../benchmark/graders/normalizer.js';

// MATH's \\boxed{} answers carry notation no correct answer has to repeat
// (`\\$40`, `69\\text{ degrees}`, `x \\in [-2,7]`, `14,\\!400`), and comma lists
// whose order the question does not ask for. Both conditions failed these alike.

describe('mathGround', () => {
  it.each([
    ['Find the real roots of [(x - 7)(x - 3)(x + 1)(x + 5) = 1680.]', '9,-7', '{9,-7}'],
    ['Find all the solutions to [3 sqrt[3]{3x - 2} = x^3 + 2.]Enter all the solutions, separated by commas.', '1,-2', '{1,-2}'],
    ['Enter the possible values of angle C, in degrees, separated by commas.', '45^\\circ, 135^\\circ', '{45^\\circ, 135^\\circ}'],
    ['What are the four integers in increasing order? (place a comma and then a space between each integer)', '4,6,14,15', '4,6,14,15'],
    ['Express them in decreasing order, separated by commas.', '12, 10, 6', '12, 10, 6'],
    ['Compute the coordinates of the center of the cube.', '(3,2,4)', '(3,2,4)'],
    ['Express your answer in interval notation.', 'x \\in [-2,7]', '[-2,7]'],
    ['How much will the offer be?', '\\$40', '40'],
    ['What is the measure of the angle?', '69\\text{ degrees}', '69'],
    ['How many minutes?', '162\\text{ minutes}', '162'],
    ['How much farther?', '\\frac{3}{4}\\pi\\text{ inches}', '\\frac{3}{4}\\pi'],
    ['In how many ways?', '14,\\!400', '14400'],
    ['Express your answer as a percent.', '7.2\\%', '7.2'],
    ['Which choice?', '\\text{(C)}', '\\text{(C)}'],
    ['What is the value?', '2\\mathrm{e}', '2\\mathrm{e}'],
  ])('%s / %s → %s', (problem, answer, ground) => {
    expect(mathGround(problem, answer)).toBe(ground);
  });
});

describe('normalize — TeX shorthand arguments', () => {
  it.each([
    ['\\frac14', '(1)/(4)'],
    ['\\frac \\pi4 + 2 - \\sqrt2', '(pi)/(4)+2-sqrt(2)'],
    ['\\frac{270}7', '(270)/(7)'],
    ['\\frac 3{4}', '(3)/(4)'],
    ['\\frac{1}{2}x', '(1)/(2)*x'],
    ['\\frac{\\sqrt{2}}{2}', '(sqrt(2))/(2)'],
  ])('%s → %s', (input, canonical) => {
    expect(normalize(input).canonical).toBe(canonical);
  });
});

describe('MATH answers with notation grade by value', () => {
  it.each([
    ['\\boxed{[-2,\\,7]}', '[-2,7]', true],
    ['\\boxed{40}', '40', true],
    ['\\boxed{69^\\circ}', '69', true],
    ['\\boxed{\\dfrac{3\\pi}{4}}', '\\frac{3}{4}\\pi', true],
    ['\\boxed{14400}', '14400', true],
    ['\\boxed{x = -2, 1}', '{1,-2}', true],
    ['\\boxed{x = -2, 2}', '{1,-2}', false],
    ['\\boxed{2 - \\sqrt{2} + \\dfrac{\\pi}{4}}', '\\frac \\pi4 + 2 - \\sqrt2', true],
    ['\\boxed{2 - \\sqrt{3} + \\dfrac{\\pi}{4}}', '\\frac \\pi4 + 2 - \\sqrt2', false],
    ['\\boxed{4\\pi - 2\\sqrt{3}\\ \\text{cm}^2}', '4\\pi - 2\\sqrt{3}', true],
    ['\\boxed{4\\pi - 3\\sqrt{3}\\ \\text{cm}^2}', '4\\pi - 2\\sqrt{3}', false],
    ['\\boxed{\\$40}', '40', true],
    ['\\boxed{\\$41}', '40', false],
    ['\\boxed{x \\in [-2, 7]}', '[-2,7]', true],
    ['\\boxed{x \\in [-2, 8]}', '[-2,7]', false],
    ['\\boxed{135, 45}', '{45^\\circ, 135^\\circ}', true],
    ['\\boxed{6, 4, 14, 15}', '4,6,14,15', false],
  ])('%s vs %s → %s', async (response, ground, want) => {
    expect((await grade(response, ground)).correct).toBe(want);
  });
});
