import { Link } from 'react-router-dom';
import backIcon from './survey-back.svg';

export default function VisitorHeader({ back, backLabel = '뒤로', brand, title, lined, action, children }) {
  return <header className={'visitor-header' + (lined ? ' visitor-header-lined' : '')}>
    {back && <Link className="visitor-icon visitor-header-back" to={back} aria-label={backLabel}>
      <img src={backIcon} alt="" />
    </Link>}
    {brand && <Link className="visitor-brand" to="/visitor">müze.</Link>}
    {title && <p className="visitor-header-title">{title}</p>}
    {children}
    {action}
  </header>;
}
