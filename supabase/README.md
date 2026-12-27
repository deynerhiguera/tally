# Supabase (cloud sync)

Tally's cloud schema for sync, as [Supabase CLI](https://supabase.com/docs/guides/cli) migrations. The CLI is a devDependency, so run it with `npx`.

```bash
npx supabase login                                  # opens the browser
npx supabase link --project-ref <your-project-ref>  # asks for the database password
npx supabase db push --dry-run                      # shows what would be applied
npx supabase db push
```

- `migrations/`: never edit a migration that was pushed; add a new file (`npx supabase migration new <name>`).
- `config.jsonc` is only for a local Supabase stack (`npx supabase start`); it doesn't change the hosted project.
- `.temp/` holds the link state and is gitignored. No keys or passwords live in this folder.
