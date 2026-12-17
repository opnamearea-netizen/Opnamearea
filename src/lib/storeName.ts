export function isAdminStoreName(name: string) {
  return name.trim().toLocaleLowerCase() === "admin";
}
