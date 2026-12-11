declare module "*.css";
declare module "*.ts?raw" {
  const source: string;
  export default source;
}
declare module "*.tsx?raw" {
  const source: string;
  export default source;
}
declare module "*.css?raw" {
  const stylesheet: string;
  export default stylesheet;
}
