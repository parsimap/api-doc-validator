// css-select 5 and cheerio-select 2 use the isTag re-export removed in
// domutils 4. Use the same predicate directly until Cheerio upgrades.
export * from 'domutils';
export { isTag } from 'domhandler';
