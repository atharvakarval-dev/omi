import { loadUsers } from "./api";
export function App() {
  return <button>{loadUsers()}</button>;
}
