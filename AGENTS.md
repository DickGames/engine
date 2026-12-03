При изменении возможностей SDK обновляйте соответствующие строки и журнал в docs/feature-parity.md. Укажите, на каких платформах проверено поведение, и ссылку на тест или воспроизводимый результат. Для новой функции без подходящей строки добавьте ID. При смене базовой версии Unity/Godot обновите docs/feature-reference.tsv через qa/feature-index.py и разберите новые темы.

## Release policy

Until the first Dick Games portal beta, use pinned Git revisions for development. Keep existing releases. Do not publish new public packages or create release tags that trigger publication. Source changes, tests and ordinary commits may continue. Keep this project independently buildable and verify affected consumer contracts.

Use the pinned DickGames/multiplayer-sdk wire crate for optional multiplayer transport. Keep the renderer independent of either deployed service.
