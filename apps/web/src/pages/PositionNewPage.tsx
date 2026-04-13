import { useTranslation } from "react-i18next";

export function PositionNewPage() {
  const { t } = useTranslation();
  return (
    <div>
      <h2>{t("positions.new.title")}</h2>
      <p className="muted">{t("positions.new.placeholder")}</p>
    </div>
  );
}
